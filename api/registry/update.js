"use strict";
// POST/GET /api/registry/update — logika di ../_registry.js
module.exports = (req, res) => require("../_registry").handlers().update(req, res);
