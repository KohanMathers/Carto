---
title: Grammar
description: The complete EBNF grammar of Carto source files.
order: 2
---

# Grammar

Notation: `{x}` means zero or more, `[x]` means optional, and `|` separates alternatives. `INDENT`, `DEDENT` and `NL` are lexer tokens ([lexical structure](/language/lexical)). A *block of X* means `INDENT X {X} DEDENT`.

```text
file          = { NL } [ module_decl ] { import_decl } { top_decl } EOF ;
module_decl   = "module" qname NL ;
import_decl   = "import" qname [ "." "{" import_item { "," import_item } "}" ] [ "as" IDENT ] NL ;
import_item   = IDENT [ "as" IDENT ] ;
qname         = IDENT { "." IDENT } ;

top_decl      = { attribute } [ "pub" [ "mut" ] ]
                ( type_decl | enum_decl | data_decl | table_decl | state_decl
                | const_decl | fn_decl | extern_decl | event_decl
                | map_decl | template_decl | track_decl | migrate_decl | test_decl ) ;

attribute     = "@" IDENT [ "(" [ arg_list ] ")" ] [ NL ] ;

(* ---------- types & data ---------- *)
type_decl     = "type" IDENT [ "<" IDENT { "," IDENT } ">" ] NL INDENT { field_decl } DEDENT ;
field_decl    = { attribute } IDENT ":" type [ "in" range ] [ "=" expr ] NL ;
enum_decl     = "enum" IDENT ( "=" IDENT { "|" IDENT } NL
                             | NL INDENT { { attribute } IDENT NL } DEDENT ) ;
type          = base_type [ "?" ] ;
base_type     = qname [ "<" type { "," type } ">" ] | "fn" "(" [ type { "," type } ] ")" "->" type ;
range         = add_expr ".." add_expr ;

data_decl     = "data" IDENT ":" type ( "=" expr NL | NL INDENT { assign } DEDENT ) ;
assign        = IDENT "=" expr NL ;
table_decl    = "table" IDENT ":" type NL INDENT header_row { table_row } DEDENT ;
header_row    = "|" IDENT "|" { IDENT "|" } NL ;           (* the first column is "id" *)
table_row     = "|" IDENT "|" { [ expr ] "|" } NL ;

state_decl    = ( "state" | "local" ) NL INDENT { var_decl } DEDENT ;
var_decl      = { attribute } IDENT ":" type [ "in" range ] "=" expr NL ;
const_decl    = "const" IDENT [ ":" type ] "=" ( expr | lambda ) NL ;
fn_decl       = "fn" IDENT "(" [ params ] ")" "->" type "=" expr NL ;
params        = param { "," param } ;
param         = IDENT ":" type [ "=" expr ] ;

extern_decl   = "extern" ( "query" | "action" ) IDENT "(" [ params ] ")" [ "->" type ] NL ;
event_decl    = [ "exclusive" ] "event" IDENT [ "(" params ")" ] NL ;
track_decl    = "track" IDENT [ "[" type "]" ] ":" qname NL ;

(* ---------- maps ---------- *)
map_decl      = "map" IDENT [ "(" [ params ] ")" ] [ "->" type ] NL INDENT { map_item } DEDENT ;
map_item      = { attribute } ( state_decl | handler | when_handler | node_decl | group_decl | use_decl ) ;
group_decl    = "group" IDENT NL INDENT { map_item } DEDENT ;
node_decl     = "node" IDENT [ ":" qname ] NL INDENT { payload_assign } { stmt } DEDENT ;
payload_assign= IDENT "=" expr NL ;
use_decl      = "use" qname [ "<" type { "," type } ">" ] "as" IDENT "(" [ arg_list ] ")" NL ;

template_decl = "template" IDENT [ "<" IDENT { "," IDENT } ">" ] "(" [ params ] ")" NL
                INDENT { map_item } DEDENT ;

(* ---------- statements ---------- *)
stmt          = beat | say | effect | if_stmt | branch_stmt | vary_stmt
              | call_stmt | transition | choice_stmt | { attribute } handler | { attribute } when_handler
              | track_stmt | "await" [ "until" expr ] NL ;

beat          = qname "(" [ arg_list ] ")" suffix NL ;
say           = qname [ "(" [ arg_list ] ")" ] ":" STRING suffix NL ;
suffix        = [ "if" expr ] { tag | attribute } [ PIN ] ;
tag           = "#" IDENT [ "=" ( IDENT | NUMBER | STRING ) ] ;
PIN           = "~" [A-Za-z0-9_.]+ ;

effect        = "set" place set_op expr [ "if" expr ] NL
              | "do" qname "(" [ arg_list ] ")" [ "if" expr ] NL
              | "let" IDENT [ ":" type ] "=" ( expr | "call" call_expr | "join" track_ref ) NL ;
set_op        = "=" | "+=" | "-=" | "*=" | "/=" ;
place         = IDENT { "." IDENT | "[" expr "]" } ;

track_stmt    = "spawn" track_ref [ "(" [ arg_list ] ")" ] [ "if" expr ] NL
              | "stop" ( track_ref | qname "[" "*" "]" ) [ "if" expr ] NL
              | "join" track_ref NL
              | "raise" qname [ "(" [ arg_list ] ")" ] [ "if" expr ] NL ;
track_ref     = qname [ "[" expr "]" ] ;

if_stmt       = "if" expr NL block { "elif" expr NL block } [ "else" NL block ] ;
branch_stmt   = "branch" NL INDENT { ( expr | "else" ) "->" target NL } DEDENT ;
vary_stmt     = "vary" [ "sequence" | "cycle" | "once" | "shuffle" | "random" ] [ PIN ] NL
                INDENT { vary_branch } DEDENT ;
vary_branch   = "-" [ "(" NUMBER ")" ] ( stmt [ block ] | NL block ) ;
call_stmt     = "call" call_expr NL ;
call_expr     = qname "(" [ arg_list ] ")" ;

transition    = "->" target NL ;
target        = "end" [ "(" expr ")" ] | "back" | "next" | "self" | "stay"
              | qname [ "(" [ arg_list ] ")" ] ;

choice_stmt   = "choice" NL INDENT { option } [ ">" "else" "->" target NL ] DEDENT ;
option        = ">" [ "once" ] [ "(" arg_list ")" ] STRING
                [ "if" expr ] [ "requires" expr [ "else" STRING ] ]
                { tag | attribute } [ PIN ]
                ( "->" target NL | NL block ) ;

handler       = "on" qname [ "(" IDENT { "," IDENT } ")" ] [ "if" expr ] ( "->" target NL | NL block ) ;
when_handler  = "when" expr ( "->" target NL | NL block ) ;

block         = INDENT stmt { stmt } DEDENT ;

(* ---------- migration & tests ---------- *)
migrate_decl  = "migrate" "from" STRING NL block ;
test_decl     = "test" STRING NL INDENT { test_stmt } DEDENT ;
test_stmt     = "start" qname [ "(" [ arg_list ] ")" ] [ "with" qname "=" expr { "," qname "=" expr } ] NL
              | "mock" "query" qname "(" [ arg_list ] ")" "=" expr NL
              | "choose" ( STRING | NUMBER ) [ "in" track_ref ] NL
              | "send" qname [ "(" [ arg_list ] ")" ] [ "to" track_ref ] NL
              | "spawn" track_ref [ "(" [ arg_list ] ")" ] NL
              | "stop" ( track_ref | qname "[" "*" "]" ) NL
              | "step" [ track_ref ] NL
              | "expect" expect_body NL ;
expect_body   = "beat" call_expr [ "in" track_ref ]
              | "choices" "[" [ STRING { "," STRING } ] "]" [ "in" track_ref ]
              | "choice" STRING [ "disabled" ] [ "in" track_ref ]
              | "at" qname
              | track_ref "at" qname
              | "action" qname [ "(" [ arg_list ] ")" ]
              | "raised" qname [ "(" [ arg_list ] ")" ]
              | "ended" [ expr ]
              | "rejected"
              | [ "not" ] "running" track_ref
              | expr ;

(* ---------- expressions ---------- *)
arg_list      = arg { "," arg } [ "," ] ;
arg           = [ IDENT ":" ] ( expr | target ) | tag ;    (* targets only for Target parameters *)
expr          = cond_expr ;
cond_expr     = or_expr [ "if" or_expr "else" cond_expr ] ;
or_expr       = and_expr { "or" and_expr } ;
and_expr      = cmp_expr { "and" cmp_expr } ;
cmp_expr      = in_expr [ ( "==" | "!=" | "<" | "<=" | ">" | ">=" ) in_expr ] ;
in_expr       = coalesce [ [ "not" ] "in" coalesce ] ;
coalesce      = add_expr [ "??" coalesce ] ;
add_expr      = mul_expr { ( "+" | "-" ) mul_expr } ;
mul_expr      = unary { ( "*" | "/" | "%" ) unary } ;
unary         = ( "-" | "not" ) unary | postfix ;
postfix       = primary { "." IDENT | "?." IDENT | "[" expr "]" | "(" [ arg_list ] ")" | "as" type } ;
primary       = literal | qname | "(" expr ")" | list_lit | map_lit | lambda ;
list_lit      = "[" [ expr { "," expr } ] "]" ;
map_lit       = "{" [ expr ":" expr { "," expr ":" expr } ] "}" ;
lambda        = "|" [ IDENT { "," IDENT } ] "|" expr ;
```

## Disambiguation

- The `say` rule and the `beat` rule overlap on their first tokens. The parser tells them apart by a `:` followed by a `STRING` at the top level of the line.
- In `cond_expr`, an `if` with no matching `else` is not part of the expression. It is left for a statement guard (`set x = 1 if ready`).
- A `node` body begins with payload assignments: lines of the form `IDENT "=" …`. One after a statement is `E0051`.
- `on` and `when` inside a node body must be at its top level, not inside an `if`, `vary` or option body.
- A const or `fn` initializer may continue on an indented line after `=`.
