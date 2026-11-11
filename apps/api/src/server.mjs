import { createServer } from 'node:http';

const port = Number(process.env.API_PORT || 4000);

createServer((request, response) => {
  if (request.url === '/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok', service: 'api' }));
    return;
  }
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ service: 'api', status: 'foundation' }));
}).listen(port, '0.0.0.0', () => {
  console.log(`API foundation listening on ${port}`);
});
