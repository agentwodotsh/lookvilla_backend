module.exports = {
  apps: [
    {
      name: 'lookvilla-api',
      script: './node_modules/.bin/tsx',
      args: 'src/server.ts',
      env: {
        NODE_ENV: 'production',
        PORT: 4000,
        HOST: '127.0.0.1',
      },
    },
  ],
};
