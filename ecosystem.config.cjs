/* global __dirname */
// P9.1 — PM2 process file for the server: `pm2 start ecosystem.config.cjs`.
// ONE process in fork mode: scan jobs and their cache live in memory (P8.2), so a second
// process would scan separately and serve different progress. Don't switch to cluster mode.
module.exports = {
	apps: [
		{
			name: "deadstock",
			script: "node_modules/@react-router/serve/bin.js",
			args: "./build/server/index.js",
			cwd: __dirname,
			exec_mode: "fork",
			instances: 1,
			// Secrets come from .env next to this file (Node 20.6+ reads it natively).
			node_args: "--env-file=.env",
			env: {
				NODE_ENV: "production",
				PORT: "3000",
				// Listen on localhost only; Nginx is the public entry point.
				HOST: "127.0.0.1",
			},
			max_memory_restart: "700M",
			kill_timeout: 10000,
			time: true,
		},
	],
};
