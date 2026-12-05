import json


def handle(event, _context):
    http = event.get("requestContext", {}).get("http", {})
    return {
        "statusCode": 200,
        "headers": {"content-type": "application/json"},
        "body": json.dumps({
            "marker": "toyama-pulse-spike",
            "path": event.get("rawPath"),
            "method": http.get("method"),
        }),
    }
