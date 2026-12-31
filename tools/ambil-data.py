import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import server
data = server.fetch_macro_snapshot()
try:
    rows = server._http_get_json('https://nfs.faireconomy.media/ff_calendar_thisweek.json', timeout=15.0)
    data['calendar'] = [{'title': r['title'], 'date': r['date']} for r in rows
                        if r.get('country') == 'USD' and r.get('impact') == 'High']
except Exception as e:
    print('kalender gagal:', e); data['calendar'] = None
for k, v in data['indicators'].items():
    print(k, 'OK' if v.get('available') else 'GAGAL')
with open('macro.json', 'w') as f:
    json.dump(data, f)
