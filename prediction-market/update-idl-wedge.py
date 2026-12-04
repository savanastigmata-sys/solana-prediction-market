#!/usr/bin/env python3
"""Update target/idl/prediction_market.json + target/types/prediction_market.ts
for the Pyth wedge (create_pyth_market, resolve_by_pyth, Market.feed_id /
threshold_price, 4 new errors). Run once. Verifies discriminators against
sha256('global:<name>')[:8] and checks the untouched instructions still
match the pre-existing file. No anchor CLI on this VM, so the IDL is
maintained by hand — keep this script for the next program change."""
import copy
import hashlib
import json

IDL_PATH = "target/idl/prediction_market.json"
TS_PATH = "target/types/prediction_market.ts"

NEW_ERRORS = [
    {"code": 6015, "name": "InvalidThreshold", "msg": "Threshold price must be positive (Pyth market)"},
    {"code": 6016, "name": "InvalidPythPrice", "msg": "Pyth price is invalid (must be positive with exponent -8)"},
    {"code": 6017, "name": "PythConfTooWide", "msg": "Pyth confidence too wide (conf/price over 2%)"},
    {"code": 6018, "name": "InvalidFeedId", "msg": "Invalid Pyth feed id"},
]

MARKET_NEW_FIELDS = [
    {"name": "feed_id", "type": {"array": ["u8", 32]}},
    {"name": "threshold_price", "type": "i64"},
]


def disc(name):
    return list(hashlib.sha256(f"global:{name}".encode()).digest()[:8])


def create_pyth_market_ix(camel):
    def n(s):
        return "".join(w.capitalize() if i else w for i, w in enumerate(s.split("_"))) if camel else s
    # account names: system_program -> systemProgram in TS
    sysname = "systemProgram" if camel else "system_program"
    return {
        "name": n("create_pyth_market"),
        "docs": [
            "Create a Pyth market (\"Will SOL close above $X?\"). Same pool as",
            "`create_market`, plus a stored feed id + threshold price (in feed",
            "scale, expo -8, i.e. dollars * 10^8). Anyone can later resolve it",
            "via `resolve_by_pyth` once `end_time` passes.",
        ],
        "discriminator": disc("create_pyth_market"),
        "accounts": [
            {"name": "creator", "writable": True, "signer": True},
            {
                "name": "market",
                "writable": True,
                "pda": {
                    "seeds": [
                        {"kind": "const", "value": [109, 97, 114, 107, 101, 116]},
                        {"kind": "account", "path": "creator"},
                        {"kind": "arg", "path": "marketId" if camel else "market_id"},
                    ]
                },
            },
            {"name": sysname, "address": "11111111111111111111111111111111"},
        ],
        "args": [
            {"name": "question", "type": "string"},
            {"name": n("end_time"), "type": "i64"},
            {"name": n("market_id"), "type": "u64"},
            {"name": n("seed_amount"), "type": "u64"},
            {"name": n("threshold_price"), "type": "i64"},
        ],
    }


def resolve_by_pyth_ix(camel):
    def n(s):
        return "".join(w.capitalize() if i else w for i, w in enumerate(s.split("_"))) if camel else s
    market_pda = {
        "seeds": [
            {"kind": "const", "value": [109, 97, 114, 107, 101, 116]},
            {"kind": "account", "path": "market.creator", "account": "market" if camel else "Market"},
            {"kind": "account", "path": "market.market_id", "account": "market" if camel else "Market"},
        ]
    }
    return {
        "name": n("resolve_by_pyth"),
        "docs": [
            "Resolve a Pyth market from the sponsored SOL/USD price feed.",
            "Permissionless — any signer may call it after `end_time`. The",
            "outcome is the price AT THE TIME THIS TX EXECUTES (not the price",
            "at `end_time`). `resolve_market` (creator-only) stays as the",
            "fallback if the feed dies.",
        ],
        "discriminator": disc("resolve_by_pyth"),
        "accounts": [
            {"name": "market", "writable": True, "pda": market_pda},
            {"name": n("price_update"), "writable": False},
            {"name": "resolver", "signer": True},
        ],
        "args": [],
    }


def camel_field(f):
    out = dict(f)
    name = f["name"]
    out["name"] = "".join(w.capitalize() if i else w for i, w in enumerate(name.split("_")))
    return out


def update_idl(d, camel):
    d = copy.deepcopy(d)
    # 1. instructions: insert after create_market / resolve_market
    names = [i["name"] for i in d["instructions"]]
    cm = "createMarket" if camel else "create_market"
    rm = "resolveMarket" if camel else "resolve_market"
    assert cm in names and rm in names, names
    # sanity: existing discriminators still match sha256
    for i in d["instructions"]:
        snake = "".join(f"_{c.lower()}" if c.isupper() else c for c in i["name"]).lstrip("_")
        assert i["discriminator"] == disc(snake), f"discriminator drift on {i['name']}"
    d["instructions"].insert(names.index(cm) + 1, create_pyth_market_ix(camel))
    names = [i["name"] for i in d["instructions"]]
    d["instructions"].insert(names.index(rm) + 1, resolve_by_pyth_ix(camel))
    # 2. Market fields (types section; in the TS file the type is named
    # 'market', in JSON 'Market' — match case-insensitively).
    for t in d["types"]:
        if t["name"].lower() == "market":
            fields = t["type"]["fields"]
            assert fields[-1]["name"] in ("bump",), fields[-1]
            for f in MARKET_NEW_FIELDS:
                fields.append(camel_field(f) if camel else dict(f))
    # 3. errors
    assert d["errors"][-1]["code"] == 6014, d["errors"][-1]
    d["errors"].extend(copy.deepcopy(NEW_ERRORS))
    return d


def main():
    with open(IDL_PATH) as f:
        idl = json.load(f)
    new_idl = update_idl(idl, camel=False)
    with open(IDL_PATH, "w") as f:
        json.dump(new_idl, f, indent=2)
        f.write("\n")
    print("updated", IDL_PATH, "instructions:", [i["name"] for i in new_idl["instructions"]])

    with open(TS_PATH) as f:
        raw = f.read()
    header, _, body = raw.partition("export type PredictionMarket = ")
    assert header and body, "unexpected TS file layout"
    body = body.rstrip()
    assert body.endswith(";")
    ts_idl = json.loads(body[:-1])
    new_ts = update_idl(ts_idl, camel=True)
    with open(TS_PATH, "w") as f:
        f.write(header)
        f.write("export type PredictionMarket = ")
        f.write(json.dumps(new_ts, indent=2))
        f.write(";\n")
    print("updated", TS_PATH, "instructions:", [i["name"] for i in new_ts["instructions"]])
    # cross-check: TS instruction names are camelCase of JSON ones
    assert [i["name"] for i in new_ts["instructions"]] == [
        "buyNo", "buyYes", "claimWinnings", "closeMarket", "createMarket",
        "createPythMarket", "resolveMarket", "resolveByPyth", "sellNo", "sellYes",
    ]
    assert [i["name"] for i in new_idl["instructions"]] == [
        "buy_no", "buy_yes", "claim_winnings", "close_market", "create_market",
        "create_pyth_market", "resolve_market", "resolve_by_pyth", "sell_no", "sell_yes",
    ]
    print("OK — both IDLs consistent")


if __name__ == "__main__":
    main()
