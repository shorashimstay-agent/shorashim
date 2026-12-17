#!/usr/bin/env python3
"""Registers an environment with SignWell, once: its own API Application and the webhook that tells
the web app what happened to an agreement (apps-script/src/Agreement.js, signwellWebhook_).

  python3 apps-script/signwell_setup.py --env staging
  python3 apps-script/signwell_setup.py --env staging --check     # what is registered; changes nothing

The SignWell API key is read from the file SHORASHIM_SIGNWELL_KEY names in .env (never printed, never
committed) and written into the environment's booking config with the IDs SignWell returns:
signwell = { apiKey, appId, hookId, testMode }. Staging stays in test mode (documents that bind nobody
and cost nothing); production is written with testMode false. The webhook points at the web app:
<webAppUrl>?action=signwell. Run deploy.py afterwards so the script sees the new config.
Running it again reuses the application and webhook it recorded, if SignWell still has them.
"""
import argparse
import json
import sys

import requests

from deploy import ENVS, local_file, save

API = "https://www.signwell.com/api/v1"


def call(key, method, path, body=None):
    r = requests.request(method, API + path, json=body, headers={"X-Api-Key": key, "Accept": "application/json"}, timeout=60)
    if r.status_code >= 300:
        sys.exit(f"SignWell {method} {path} -> {r.status_code}: {r.text[:300]}")
    return r.json() if r.content else {}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--env", required=True, choices=list(ENVS))
    ap.add_argument("--check", action="store_true", help="show what is registered and change nothing")
    args = ap.parse_args()
    config_path = local_file(ENVS[args.env]["config"])
    cfg = json.loads(config_path.read_text())
    key = local_file("SHORASHIM_SIGNWELL_KEY").read_text().strip()
    if not cfg.get("webAppUrl"):
        sys.exit("The booking config has no webAppUrl: deploy the web app first.")
    sw = dict(cfg.get("signwell") or {})
    hook_url = cfg["webAppUrl"] + "?action=signwell"

    apps = call(key, "GET", "/api_applications")
    apps = apps if isinstance(apps, list) else apps.get("api_applications", apps.get("data", []))
    hooks = call(key, "GET", "/hooks")
    hooks = hooks if isinstance(hooks, list) else hooks.get("hooks", hooks.get("data", []))
    app = next((a for a in apps if a.get("id") == sw.get("appId")), None)
    hook = next((h for h in hooks if h.get("id") == sw.get("hookId")), None)
    if args.check:
        print(f"{args.env}: application {'registered' if app else 'missing'}, webhook {'registered' if hook else 'missing'}"
              + (f" -> {hook.get('callback_url')}" if hook else "") + f"; testMode {sw.get('testMode')}")
        return

    if not app:
        app = call(key, "POST", "/api_applications", {"name": "Shorashim " + args.env})
    if hook and hook.get("callback_url") != hook_url:
        call(key, "DELETE", f"/hooks/{hook['id']}")
        hook = None
    if not hook:
        hook = call(key, "POST", "/hooks", {"callback_url": hook_url, "api_application_id": app["id"]})
    sw.update({"apiKey": key, "appId": app["id"], "hookId": hook["id"], "testMode": args.env != "production"})
    cfg["signwell"] = sw
    save(config_path, cfg)
    print(f"{args.env}: SignWell application and webhook registered; testMode {sw['testMode']}. Run deploy.py so the script sees them.")


if __name__ == "__main__":
    main()
