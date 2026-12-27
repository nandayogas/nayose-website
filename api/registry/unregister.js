"use strict";
// POST/GET /api/registry/unregister — logika di ../_registry.js
module.exports = (req, res) => require("../_registry").handlers().unregister(req, res);
