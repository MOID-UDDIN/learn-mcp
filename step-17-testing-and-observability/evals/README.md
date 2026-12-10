# Tool selection evals

Run `npm run evals` to validate the fixture without using credits. With a funded Anthropic API account, use `npm run evals -- --choice` to score model tool selection against the deployed catalog. This mode sends tool schemas and evaluates the returned choice without dispatching it. Use `npm run evals -- --live` to run three cases with the Anthropic MCP connector and its restricted read-only toolset.

The API modes require a model ID, an isolated HTTPS MCP endpoint, a read-scoped demo OAuth access token for that endpoint, and an Anthropic API key. Set `EVAL_MODEL`, `EVAL_MCP_URL`, `EVAL_MCP_TOKEN`, and `ANTHROPIC_API_KEY` in the ignored local `.dev.vars` file. Only use synthetic demo data in live evals. Keep tokens out of results and screenshots.

For the zero-cost path, run each prompt against the deployed connector in a fresh Claude conversation and a fresh ChatGPT conversation. Record the actual tool, arguments and widget, then mark each result. Cases 29 and 30 use intentionally absent IDs and should produce a clear status error. Record first-pass and final results independently for each client.

See manual-results.md for the observed client runs, argument verification gaps, and Claude usage limit.
