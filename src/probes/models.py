"""Only a pre-authorized worker's own loopback runtime. No proxies or redirects."""
import http.client
import json
import re
import sys

def request(path, data=None):
    c = http.client.HTTPConnection("127.0.0.1", 11434, timeout=120 if data else 3)
    try:
        body = None if data is None else json.dumps(data).encode()
        c.request("POST" if data else "GET", "/api/"+path, body, {"Content-Type":"application/json"})
        r = c.getresponse()
        if r.status != 200:
            raise ValueError()
        payload = r.read(1048577)
        if len(payload)>1048576:
            raise ValueError()
        return json.loads(payload)
    finally:
        c.close()

def inventory():
    running = {(m["name"],m["digest"]):m for m in request("ps")["models"]}
    for m in request("tags")["models"][:64]:
        name,digest = m["name"],m["digest"]
        if not re.fullmatch("[A-Za-z0-9_.:-]{1,64}",name) or not re.fullmatch("[a-f0-9]{64}",digest):
            continue
        if "cloud" in name.lower() or m.get("remote_host") or m.get("remote_model"):
            continue
        run = running.get((name,digest),{})
        if run.get("remote_host") or run.get("remote_model"):
            continue
        yield dict(name=name,digest=digest,loaded=bool(run and run.get("size",0)>0),
                   vram=run.get("size_vram",0)//1048576,context=run.get("context_length",0))
models=list(inventory())
if len(sys.argv)==1:
    print(json.dumps(models))
else:
    # Receive the task through stdin only. The -c script is fixed by the manager.
    call=json.load(sys.stdin)
    item=next(m for m in models if m["name"]==call["name"] and m["digest"]==call["digest"]
              and m["loaded"] and m["context"]>=call["context"])
    result=request("generate",dict(model=item["name"],prompt=call["prompt"],stream=False,
                                   options=dict(num_predict=512)))
    if not result.get("done") or result.get("done_reason")=="length" or result.get("model")!=item["name"]:
        raise ValueError()
    print(json.dumps(dict(reply=result["response"],duration=result.get("total_duration",0)//1000000,
                          tokens=result.get("eval_count",0))))
