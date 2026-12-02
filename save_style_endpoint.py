import http.server
import json
import sqlite3

DB_PATH = '/home/bromidze/pokemon_pipeline/db/guppylm_cards.db'

class SaveHandler(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get('content-length', 0))
        body = self.rfile.read(length).decode('utf-8')
        data = json.loads(body) if body else {}

        if self.path == '/api/save-style':
            css_rule = data.get('css', '')
            if css_rule:
                with open('src/style.css', 'a', encoding='utf-8') as f:
                    f.write('\n\n/* AI Applied Style */\n' + css_rule + '\n')
            self.send_response(200)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"status":"saved"}')

        elif self.path == '/api/save-desc':
            card_id = data.get('id')
            new_text = data.get('text')
            if card_id and new_text:
                try:
                    conn = sqlite3.connect(DB_PATH)
                    cur = conn.cursor()
                    cur.execute("UPDATE cards SET flavor_text_uk = ?, flavor_text_ua = ? WHERE id = ?", (new_text, new_text, card_id))
                    conn.commit()
                    conn.close()
                except Exception as e:
                    print("DB Save Error:", e)
            self.send_response(200)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Type', 'application/json')
            self.end_headers()
            self.wfile.write(b'{"status":"desc_saved"}')

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.end_headers()

if __name__ == '__main__':
    http.server.HTTPServer(('127.0.0.1', 8899), SaveHandler).serve_forever()
