CREATE TABLE model_calls(
 id text PRIMARY KEY, at_ms bigint NOT NULL, kind text NOT NULL, model text NOT NULL,
 operation text NOT NULL, outcome text NOT NULL, elapsed_ms bigint NOT NULL,
 input_tokens bigint, output_tokens bigint, audio_ms bigint, cost_micro_cny bigint
);
CREATE INDEX model_calls_recent ON model_calls(at_ms DESC);
GRANT SELECT,INSERT,DELETE ON model_calls TO ameet_app;
