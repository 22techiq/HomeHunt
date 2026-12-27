// Explicit route: avoids relying on catch-all parameter parsing for the public listings feed.
const handler = require('../lib/api-handler');
module.exports = (req, res) => { req.__homehuntPath = '/listings'; return handler(req, res); };
