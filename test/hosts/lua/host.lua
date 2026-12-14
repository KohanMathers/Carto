package.path = arg[1] .. "/?.lua;" .. package.path
local Carto = require("carto_generated")
local fx = require("fixture")
Carto.null = fx.NULL

local counts, order = {}, {}
for _, r in ipairs(fx.records) do
  local ok, err = Carto.decode(r.type, r.value)
  if not ok then error("decode failed: " .. err) end
  if not counts[r.type] then counts[r.type] = 0; order[#order + 1] = r.type end
  counts[r.type] = counts[r.type] + 1
end

assert(not Carto.decode("game.cast.Line", { speaker = { ["$ref"] = "game.cast.greta" }, text = "x", mood = { ["$enum"] = "game.cast.Mood", v = "furious" } }))

local impl = {
  player_level = function() return 7 end,
  play_sfx = function(id) assert(type(id) == "string") end,
  path_writable = function(path) return true end,
  disk_free_mb = function(path) return 2000 end,
  write_config = function(cfg) assert(cfg.path == "/usr/local/acme" and cfg.components[2] == "docs") end,
}
local host = Carto.make_host(impl)
for _, c in ipairs(fx.calls) do
  local r = c.kind == "query" and host.query(c.name, c.args) or host.action(c.name, c.args)
  if c.kind == "query" then assert(r == c.result, c.name .. " returned " .. tostring(r)) end
end
assert(not pcall(Carto.make_host, { player_level = impl.player_level }), "incomplete hosts must be rejected")

table.sort(order)
for _, t in ipairs(order) do print(t .. " " .. counts[t]) end
print("calls " .. #fx.calls)
