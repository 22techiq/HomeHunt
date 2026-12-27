// Explicit deployment/database health endpoint.
const handler = require('../lib/api-handler');
module.exports = (req, res) => { req.__homehuntPath = '/health'; return handler(req, res); };
