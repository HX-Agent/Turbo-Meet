[CmdletBinding()]
param(
 [ValidateSet('check','init','start','status','stop','admin','trust','allow','revoke','backup','restore')]
 [string]$Action='status',
 [string]$Root='D:\AMeet-Server',
 [string]$IP,
 [string]$MeetHost,
 [string]$Login='admin',
 [string]$DisplayName='Administrator',
 [string]$Archive
)
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Resolve-Path "$PSScriptRoot\..\..")
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { $env:Path='D:\Docker\Desktop\resources\bin;'+$env:Path }
$envFile=Join-Path $Root 'config\server.env'
function Invoke-PilotCompose {
 & docker compose --env-file $envFile -p ameet-lan -f compose.server.yaml @args
 if ($LASTEXITCODE) {throw 'Compose command failed'}
}
function Get-PhysicalIPv4 {
 $interfaces=(Get-NetAdapter -Physical | Where-Object Status -EQ 'Up').ifIndex
 Get-NetIPAddress -AddressFamily IPv4 | Where-Object {($_.InterfaceIndex -in $interfaces) -and ($_.IPAddress -notlike '169.254.*') -and ($_.AddressState -eq 'Preferred')}
}
if ($Action -eq 'check'){
 docker version
 docker compose version
 docker compose ls --all
 Get-PhysicalIPv4 | Format-Table InterfaceAlias,IPAddress,PrefixLength
 Get-NetConnectionProfile | Format-Table InterfaceAlias,NetworkCategory
 Get-NetTCPConnection -State Listen | Where-Object LocalPort -In 443,3860,5432,7880,7881,8081 | Format-Table LocalAddress,LocalPort
 Get-NetUDPEndpoint | Where-Object LocalPort -In 7882,8082 | Format-Table LocalAddress,LocalPort
 Get-PSDrive -PSProvider FileSystem
 exit
}
if ($Action -eq 'init' -or ($Action -eq 'start' -and !(Test-Path -LiteralPath $envFile))){
 $addresses=@(Get-PhysicalIPv4)
 if (!$IP -and $addresses.Count -eq 1){$IP=$addresses[0].IPAddress}
 if (!$IP -or $IP -notin $addresses.IPAddress) {throw 'Choose a physical address using -IP'}
 if (!$MeetHost){$MeetHost=$IP}
 node scripts/server-config.js $Root $IP $MeetHost
 if ($LASTEXITCODE){throw 'Configuration failed'}
 if ($Action -eq 'init'){exit}
}
$cfg=Get-Content -LiteralPath $envFile -Raw | ConvertFrom-StringData
$ca=Join-Path $Root 'config\ca.crt'
$group='AMeet-LAN-Pilot'
switch($Action){
 'start' {
   if ($cfg.LAN_IP -notin (Get-PhysicalIPv4).IPAddress){throw 'LAN address changed. Run init -IP with the new address first.'}
   Invoke-PilotCompose up -d --build --wait --wait-timeout 150
   Invoke-PilotCompose cp gateway:/data/caddy/pki/authorities/local/root.crt $ca
   Get-FileHash -LiteralPath $ca
   Write-Host $cfg.BASE_URL
 }
 'status' {
   Invoke-PilotCompose ps -a
   Invoke-PilotCompose exec -T api node -e "fetch('http://localhost:3860/readyz').then(r=>r.text()).then(console.log)"
   Write-Host $cfg.BASE_URL
 }
 'admin' {Invoke-PilotCompose exec api node scripts/server-admin.js $Login $DisplayName}
 'stop' {
   $busy=Invoke-PilotCompose exec -T postgres psql -U postgres -d ameet -Atc "select exists(select 1 from meetings where status in ('live','processing') union all select 1 from jobs where state='running')"
   if($busy -ne 'f'){throw 'Finish live meetings and jobs first'}
   Invoke-PilotCompose stop
 }
 'trust' {
   Write-Host 'CA file SHA-256:' (Get-FileHash -LiteralPath $ca).Hash
   if ((Read-Host 'Compare SHA256 with the server. Type TRUST to install for current user') -ceq 'TRUST'){
    Import-Certificate -FilePath $ca -CertStoreLocation Cert:\CurrentUser\Root
   }
 }
 'revoke' {Get-NetFirewallRule -DisplayGroup $group -ErrorAction SilentlyContinue | Remove-NetFirewallRule}
 'allow' {
   if (!(New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltinRole]::Administrator)) {throw 'Run allow.cmd as administrator'}
   $nic=Get-PhysicalIPv4 | Where-Object IPAddress -EQ $cfg.LAN_IP
   if(!$nic -or $nic.PrefixLength -lt 16){throw 'Check the pilot subnet'}
   $octets=([ipaddress]$nic.IPAddress).GetAddressBytes()
   for($i=0;$i -lt 4;$i++){
     $bits=[Math]::Min(8,[Math]::Max(0,([int]$nic.PrefixLength-8*$i)))
     $octets[$i]=$octets[$i] -band (256-[Math]::Pow(2,8-$bits))
   }
   $subnet=($octets -join '.')+'/'+$nic.PrefixLength
   $profile=(Get-NetConnectionProfile -InterfaceIndex $nic.InterfaceIndex).NetworkCategory.ToString().Replace('DomainAuthenticated','Domain')
   $scope=@{Group=$group;Direction='Inbound';Action='Allow';InterfaceAlias=$nic.InterfaceAlias;RemoteAddress=$subnet;LocalAddress=$cfg.LAN_IP;Profile=$profile;EdgeTraversalPolicy='Block'}
   Get-NetFirewallRule -DisplayGroup $group -ErrorAction SilentlyContinue | Remove-NetFirewallRule
   New-NetFirewallRule @scope -DisplayName 'AMeet LAN HTTPS and ICE' -Protocol TCP -LocalPort $cfg.HTTPS_PORT,$cfg.RTC_TCP
   New-NetFirewallRule @scope -DisplayName 'AMeet LAN media' -Protocol UDP -LocalPort $cfg.RTC_UDP
 }
 'restore' {
   if(!$Archive){throw 'Specify -Archive and use a new installation with an empty database volume.'}
   Invoke-PilotCompose build api
   Invoke-PilotCompose run --rm migrate
   node scripts/server-archive.js restore $Root ameet-lan $Archive
   if ($LASTEXITCODE){throw 'Restore failed'}
 }
 default {
   node scripts/server-archive.js $Action $Root ameet-lan $Archive
   if ($LASTEXITCODE){throw 'Backup or restore failed'}
 }
}
