"""Read-only Phase 12 smoke test for the EXISTING standalone UI gateway."""
import argparse, json, time
from datetime import datetime, timezone
from urllib.parse import urlencode
import httpx

p=argparse.ArgumentParser()
p.add_argument('--ui-url', default='http://127.0.0.1:8090')
p.add_argument('--backend-url', default='http://127.0.0.1:8081')
p.add_argument('--project-path', required=True)
p.add_argument('--output', default='phase12_ui_results.json')
a=p.parse_args()
checks=[]

def check(label,url,expect='json'):
    start=time.perf_counter()
    try:
        with httpx.Client(timeout=30,follow_redirects=False) as c:
            r=c.get(url)
        valid=r.status_code==200
        payload=None
        if valid and expect=='json':
            payload=r.json();valid=isinstance(payload,(dict,list))
        elif valid and expect=='html':
            valid='Knowledge Hub' in r.text and 'projectSelect' in r.text
        elif valid and expect=='js':
            valid='hubManagePanel' in r.text and '/api/knowledge-sync/connect' in r.text
        checks.append({'name':label,'passed':valid,'status':r.status_code,'elapsed_ms':round((time.perf_counter()-start)*1000),'error':None if valid else 'Unexpected response or missing expected UI contract'})
        return payload
    except Exception as exc:
        checks.append({'name':label,'passed':False,'error':str(exc),'elapsed_ms':round((time.perf_counter()-start)*1000)})
        return None

ui=a.ui_url.rstrip('/'); backend=a.backend_url.rstrip('/')
check('UI HTML Knowledge Hub navigation',ui+'/', 'html')
check('UI JS Knowledge Hub actions',ui+'/static/app.js','js')
check('UI gateway config',ui+'/ui/config')
backend_status=check('Backend knowledge sync status',backend+'/api/knowledge-sync/status')
ui_status=check('UI gateway knowledge sync status',ui+'/ui/api/api/knowledge-sync/status')
if isinstance(backend_status,dict) and isinstance(ui_status,dict):
    b={str(x.get('id')) for x in backend_status.get('sources',[]) if isinstance(x,dict)}
    u={str(x.get('id')) for x in ui_status.get('sources',[]) if isinstance(x,dict)}
    checks.append({'name':'UI/backend source ID parity','passed':b==u,'backend_count':len(b),'ui_count':len(u)})
    target=a.project_path.replace('\\','/').rstrip('/').casefold()
    matching=[x for x in ui_status.get('sources',[]) if isinstance(x,dict) and str(x.get('project_path') or '').replace('\\','/').rstrip('/').casefold()==target]
    checks.append({'name':'Project source visibility','passed':True,'source_count':len(matching),'note':'Informational: zero sources is valid until connected'})
else:
    checks.append({'name':'UI/backend source ID parity','passed':False,'error':'Status endpoints unavailable'})
check('UI gateway mapping documents',ui+'/ui/api/api/mapping-intelligence/documents?'+urlencode({'project_path':a.project_path}))
check('UI gateway knowledge documents',ui+'/ui/api/api/knowledge-base/documents')
check('UI gateway JIRA knowledge',ui+'/ui/api/api/jira-knowledge')
report={'suite':'phase12_existing_ui_readonly_contract','generated_at':datetime.now(timezone.utc).isoformat(),'ui_url':ui,'backend_url':backend,'project_path':a.project_path,'passed':sum(x['passed'] for x in checks),'total':len(checks),'results':checks,'limitations':['Read-only checks only; no sync or source mutations performed','Incremental updates, deletions, scheduler, and cross-project isolation require controlled integration tests']}
with open(a.output,'w',encoding='utf-8') as f:json.dump(report,f,indent=2)
print(f"Phase 12 UI checks: {report['passed']}/{report['total']} passed. Report: {a.output}")
raise SystemExit(0 if report['passed']==report['total'] else 1)
