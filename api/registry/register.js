"use strict";
// POST/GET /api/registry/register — logika di ../_registry.js
module.exports = (req, res) => require("../_registry").handlers().register(req, res);
