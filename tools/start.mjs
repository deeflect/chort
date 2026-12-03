process.env.NODE_ENV = 'production';
const { main } = await import('../src/core/main.ts');
await main();
