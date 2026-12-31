// PM2: `pm2 start ecosystem.config.cjs && pm2 save`
// One process runs the API and the Telegram reader (ROLE=all). To scale the API, run one `worker`
// and several `api` processes instead (a lease keeps the Telegram session to one worker anyway).
module.exports = {
  apps: [
    {
      name: 'lt-api',
      script: 'src/main.js',
      cwd: __dirname,
      exec_mode: 'fork',
      instances: 1,
      env: { NODE_ENV: 'production' }, // ROLE etc. come from .env (process env would override it)
      max_memory_restart: '900M', // the Telegram OCR worker (tesseract) needs a few hundred MB
      kill_timeout: 25000,
      restart_delay: 5000,
      time: true,
    },
  ],
};
