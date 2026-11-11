import { createServer } from 'node:http';

const port = Number(process.env.VISION_PORT || 4100);

createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok', service: 'vision' }));
    return;
  }
  response.writeHead(404);
  response.end();
}).listen(port, '0.0.0.0', () => {
  console.log(`Vision foundation listening on ${port}`);
});
