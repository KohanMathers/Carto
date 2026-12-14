mod carto_generated;
use carto_generated::*;
use std::collections::BTreeMap;

struct Impl;

impl Externs for Impl {
    fn player_level(&mut self) -> i64 {
        7
    }
    fn play_sfx(&mut self, id: String) {
        assert!(!id.is_empty());
    }
    fn path_writable(&mut self, _path: String) -> bool {
        true
    }
    fn disk_free_mb(&mut self, _path: String) -> i64 {
        2000
    }
    fn write_config(&mut self, cfg: CartoRef<Config>) {
        match cfg {
            CartoRef::Value(c) => {
                assert!(c.path == "/usr/local/acme" && c.components[1] == "docs" && !c.shortcut)
            }
            CartoRef::Ref { id } => panic!("unexpected ref {id}"),
        }
    }
}

fn main() {
    let dir = std::env::args().nth(1).expect("fixture directory");
    let text = std::fs::read_to_string(format!("{dir}/fixture.json")).unwrap();
    let fx: serde_json::Value = serde_json::from_str(&text).unwrap();
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for r in fx["records"].as_array().unwrap() {
        let ty = r["type"].as_str().unwrap();
        decode_record(ty, r["value"].clone()).unwrap_or_else(|e| panic!("{ty}: {e}"));
        *counts.entry(ty.to_string()).or_default() += 1;
    }
    let line: Line = serde_json::from_str(r#"{"$type":"game.cast.Line","speaker":{"$ref":"game.cast.greta"},"text":{"$text":"t","args":{}},"mood":{"$enum":"game.cast.Mood","v":"happy"}}"#).unwrap();
    assert_eq!(line.mood, Mood::Happy);
    assert_eq!(
        line.speaker,
        CartoRef::Ref {
            id: "game.cast.greta".into()
        }
    );
    let back = serde_json::to_string(&line).unwrap();
    assert!(
        back.contains(r#""$enum":"game.cast.Mood""#)
            && back.contains(r#""$ref":"game.cast.greta""#),
        "{back}"
    );
    assert!(serde_json::from_str::<Line>(
        r#"{"speaker":{"$ref":"x"},"text":"t","mood":"furious"}"#
    )
    .is_err());
    let mut host = Impl;
    let calls = fx["calls"].as_array().unwrap();
    for c in calls {
        let r = dispatch(
            &mut host,
            c["name"].as_str().unwrap(),
            c["args"].as_array().unwrap(),
        )
        .unwrap();
        if c["kind"] == "query" {
            assert_eq!(r, c["result"], "{}", c["name"]);
        }
    }
    for (t, n) in &counts {
        println!("{t} {n}");
    }
    println!("calls {}", calls.len());
}
