// Loaded before the unit tests (see "test" in package.json): a real key in .env
// must never make them slow, flaky or billable. dotenv keeps what is already set.
process.env.LLM_API_KEY = '';
process.env.LLM_KEYLESS = '';
