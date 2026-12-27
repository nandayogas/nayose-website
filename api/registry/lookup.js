"use strict";
// POST/GET /api/registry/lookup — logika di ../_registry.js
module.exports = (req, res) => require("../_registry").handlers().lookup(req, res);
