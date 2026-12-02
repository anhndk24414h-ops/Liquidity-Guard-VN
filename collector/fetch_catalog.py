"""Save the SSI securities list for one or more exchanges."""
import argparse
import asyncio
from datetime import datetime
import json
import logging
from pathlib import Path
import re
import sys

from ssi_sdk import AsyncAuth, AsyncData
from ssi_sdk.enums import Board

from .capture_ssi import CaptureError, MARKETS, UTC, iso, market_config, save


async def fetch_catalog(config, boards):
    instruments = {}
    async with AsyncAuth(config) as auth:
        await asyncio.wait_for(auth.authenticate(), 20)
        async with AsyncData(auth) as data:
            for board in boards:
                records = await asyncio.wait_for(data.market_data.get_securities_info_by_board(Board(board)), 20)
                for row in records:
                    exchange = getattr(row.board, "value", row.board)
                    if exchange != board or not isinstance(row.symbol, str) or not re.fullmatch(r"[A-Z0-9]{1,12}", row.symbol):
                        continue
                    if row.cw_underlying_symbol:
                        continue
                    instruments[board, row.symbol] = {
                        "symbol": row.symbol, "exchange": board,
                        "name": (row.symbol_name_vi or row.symbol_name_en or "")[:160],
                        "stock_type": row.stock_type,
                    }
    if not instruments:
        raise CaptureError("SSI_NO_INSTRUMENTS")
    return {"origin": "SSI", "as_of": iso(datetime.now(UTC)),
            "instruments": [instruments[key] for key in sorted(instruments)]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boards", nargs="+", choices=MARKETS, default=["HOSE"])
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    logging.disable(logging.CRITICAL)
    try:
        if args.out.exists():
            raise CaptureError("OUTPUT_ALREADY_EXISTS")
        catalog = asyncio.run(fetch_catalog(market_config(), list(dict.fromkeys(args.boards))))
        save(args.out, catalog)
        print(json.dumps({"instruments": len(catalog["instruments"])}, ensure_ascii=False))
    except CaptureError as error:
        print(error, file=sys.stderr)
        return 2
    except Exception:
        print("SSI_CATALOG_FAILED", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
