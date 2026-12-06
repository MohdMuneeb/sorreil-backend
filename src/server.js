const { createApp } = require('./app');
const prisma = require('./database');

async function start() {
  const app = createApp();
  await prisma.$connect();
  const port = Number(process.env.PORT || 5000);
  const host = process.env.HOST || '127.0.0.1';
  const server = app.listen(port, host, () => console.log('Sorreil API listening on ' + host + ':' + server.address().port));
  server.on('error', error => {
    console.error('HTTP listener failed', error.code);
    process.exitCode = 1;
    void prisma.$disconnect();
  });
  function shutdown() {
    server.close(async () => {
      await prisma.$disconnect();
    });
    const timeout = setTimeout(() => server.closeAllConnections(), 10_000);
    timeout.unref();
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

start().catch(async error => {
  console.error('Startup failed', error.errorCode || error.code || (error.constructor === Error ? error.message : error.name));
  process.exitCode = 1;
  await prisma.$disconnect();
});
