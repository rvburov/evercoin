"""Copy the item icons of the web (iconMap in apps/web/src/data.ts) from lucide-react into shared/icons.json.

Run after `pnpm install` (optional argument: the node_modules folder) when iconMap or lucide-react changes; shared/mobile.py builds the native icons from the
JSON, so Android and iOS builds do not need Node.js. Lucide is ISC licensed (license text kept in the JSON).
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
data = (ROOT / 'apps/web/src/data.ts').read_text()
body = re.search(r'export const iconMap: Record<string, LucideIcon> = \{(.*?)\n\};', data, re.S)[1]
names = re.findall(r'^\s*"?([a-z0-9-]+)"?: ([A-Za-z0-9]+),', body, re.M)
editor = (ROOT / 'apps/web/src/ItemEditor.tsx').read_text()
groups = re.search(r'const ICON_GROUPS[^=]*= \[(.*?)\n\];', editor, re.S)[1]
order = re.findall(r'\["([a-z]+)", \[([^\]]*)\]\]', groups)

# Папка node_modules — аргументом, если она не в этой копии проекта
base = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'node_modules'
modules = sorted((base / '.pnpm').glob('lucide-react@*/node_modules/lucide-react'))
if not modules:
    sys.exit('lucide-react not found: run pnpm install first')
package = modules[-1]
version = json.loads((package / 'package.json').read_text())['version']
index = (package / 'dist/esm/lucide-react.js').read_text()
files = {}
for exports, file in re.findall(r"export \{ (.*?) \} from '\./icons/([a-z0-9-]+)\.js';", index):
    for alias in re.findall(r'default as ([A-Za-z0-9]+)', exports):
        files[alias] = file

icons = {}
for key, component in names:
    source = (package / 'dist/esm/icons' / (files[component] + '.js')).read_text()
    nodes = re.search(r'createLucideIcon\("[^"]+", (\[.*\])\);', source, re.S)[1]
    shapes = []
    for tag, attrs in re.findall(r'\["([a-z]+)", \{(.*?)\}\]', nodes, re.S):
        values = dict(re.findall(r'([a-zA-Z0-9]+): "([^"]*)"', attrs))
        values.pop('key', None)
        shapes.append([tag, values])
    icons[key] = shapes

out = {
    'about': f'Иконки статей из lucide-react {version} для Android и iOS: shared/icons.py копирует их по iconMap '
             'из apps/web/src/data.ts, shared/mobile.py делает из них векторные иконки. Сетка 24, линия 2.',
    'license': (package / 'LICENSE').read_text().strip(),
    'groups': {group: [key.strip().strip('"') for key in keys.split(',') if key.strip()] for group, keys in order},
    # Список, а не словарь: ключи вроде phone и cookie — названия иконок, не данные
    'icons': [{'key': key, 'shapes': shapes} for key, shapes in icons.items()],
}
(ROOT / 'shared/icons.json').write_text(json.dumps(out, ensure_ascii=False, indent=1) + '\n')
print(f'{len(icons)} icons from lucide-react {version}')
