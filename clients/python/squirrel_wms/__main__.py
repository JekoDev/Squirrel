"""Print visible inventory rows as JSON Lines, optionally for a single SKU."""

import argparse
from getpass import getpass
import json
import sys

from . import Client, SquirrelError


def main():
    parser = argparse.ArgumentParser(prog="python -m squirrel_wms", description=__doc__)
    parser.add_argument("--origin", default="http://127.0.0.1:3001")
    parser.add_argument("--tenant")
    parser.add_argument("--user", required=True)
    parser.add_argument("--sku")
    args = parser.parse_args()
    try:
        with Client(args.origin) as client:
            password = getpass("Password / Passwort: ")
            try:
                client.login(args.user, password, tenant_id=args.tenant)
            except SquirrelError as error:
                if error.code != "TOTP_REQUIRED":
                    raise
                client.login(args.user, password, tenant_id=args.tenant,
                             otp=getpass("Authenticator code / Sicherheitscode: "))
            finally:
                del password
            for row in client.inventory():
                if args.sku is None or row["sku"] == args.sku:
                    print(json.dumps({key: row[key] for key in
                                      ("sku", "locationCode", "onHand", "reserved", "available")}))
    except (SquirrelError, ValueError) as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
