import { createApp } from './app.js';
import { loadDotEnv } from './env.js';

loadDotEnv();

const port = Number.parseInt(process.env.PORT || '3000', 10);
const host = process.env.HOST || '127.0.0.1';

const { server } = createApp({
  supabaseUrl: process.env.SUPABASE_URL,
  supabasePublishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
});

server.listen(port, host, () => {
  console.log(`WeCheck running at http://${host}:${port}`);
});
