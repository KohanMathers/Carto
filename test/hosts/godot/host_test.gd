extends SceneTree

class Impl:
	func player_level(): return 7
	func play_sfx(id): assert(id != "")
	func path_writable(_path): return true
	func disk_free_mb(_path): return 2000
	func write_config(cfg): assert(cfg["path"] == "/usr/local/acme")

func _init() -> void:
	var Carto = load("res://carto_generated.gd")
	var fx = JSON.parse_string(FileAccess.get_file_as_string("res://fixture.json"))
	var counts := {}
	for r in fx["records"]:
		Carto.decode(r["type"], r["value"])
		counts[r["type"]] = counts.get(r["type"], 0) + 1
	if Carto.errors.size() > 0:
		printerr("decode errors: ", Carto.errors)
		quit(1)
		return
	Carto.decode("game.cast.Line", {"speaker": {"$ref": "x"}, "text": "t", "mood": "furious"})
	if Carto.errors.size() != 1:
		printerr("a bad enum variant must be reported")
		quit(1)
		return
	var impl := Impl.new()
	if Carto.missing_externs(impl).size() > 0:
		printerr("missing externs: ", Carto.missing_externs(impl))
		quit(1)
		return
	for c in fx["calls"]:
		var r = Carto.dispatch(impl, c["name"], c["args"])
		if c["kind"] == "query" and r != c["result"]:
			printerr(c["name"], " returned ", r)
			quit(1)
			return
	var keys := counts.keys()
	keys.sort()
	for k in keys:
		print("%s %d" % [k, counts[k]])
	print("calls %d" % fx["calls"].size())
	quit(0)
