const https = require('node:https');
const dns = require('node:dns');
dns.setDefaultResultOrder('ipv4first');

const lat = 20.5904976;
const lng = 74.5250001;
const radius = 2000;

const query = `[out:json][timeout:15];
way(around:${radius}, ${lat}, ${lng})["highway"~"^(residential|tertiary|secondary|primary|unclassified|service)$"];
out geom;`;

const postData = 'data=' + encodeURIComponent(query);

const options = {
  hostname: 'overpass.openstreetmap.fr',
  port: 443,
  path: '/api/interpreter',
  method: 'POST',
  headers: {
    'Content-Type': 'application/x-www-form-urlencoded',
    'Content-Length': Buffer.byteLength(postData),
    'User-Agent': 'VelocityRunningApp/1.0'
  }
};

console.log('Sending HTTPS request to overpass.openstreetmap.fr...');
const req = https.request(options, (res) => {
  console.log('STATUS:', res.statusCode);
  res.setEncoding('utf8');
  let body = '';
  res.on('data', (chunk) => {
    body += chunk;
  });
  res.on('end', () => {
    try {
      const data = JSON.parse(body);
      console.log('Elements returned:', data.elements ? data.elements.length : 'none');
      if (data.elements && data.elements.length > 0) {
        console.log('First 3 elements sample:', JSON.stringify(data.elements.slice(0, 3), null, 2));
      } else {
        console.log('Raw body response:', body.slice(0, 200));
      }
    } catch (e) {
      console.log('Raw body response (failed to parse):', body.slice(0, 200));
    }
  });
});

req.on('error', (e) => {
  console.error('Problem with request:', e);
});

req.write(postData);
req.end();
