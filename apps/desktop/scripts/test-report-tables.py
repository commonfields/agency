#!/usr/bin/env python3
"""Check readable generated report tables using offline native fixtures."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--binary', type=Path, default=Path(__file__).resolve().parents[1] / 'target/debug/openrecord-desktop')
parser.add_argument('--out', type=Path)
args = parser.parse_args()
output = args.out or Path(tempfile.mkdtemp(prefix='openrecord-report-tables-'))
output.mkdir(parents=True, exist_ok=True)
for size in ['820x900', '1440x900']:
    tree = output / (size + '.json')
    with (output / (size + '.log')).open('w') as log:
        subprocess.run([str(args.binary), '--scene', 'agent-report-table', '--at', '1.5', '--size', size,
                        '--tree', str(tree), '--snap', str(output / (size + '.png'))],
                       stdout=log, stderr=log, check=True)
    nodes = json.loads(tree.read_text())['elements']
    tables = [n for n in nodes if n.get('role') == 'table']
    assert len(tables) == 1, 'Generated report lost its table'
    row = next(n for n in nodes if (n.get('key') or '').endswith('research-row-0'))
    assert row['rect'][3] > 60, 'Long findings are still collapsed into a single line'
    cells = [n for n in nodes if n.get('role') == 'cell']
    assert len(cells) == 8, 'Report lost a cell'
    for node in nodes:
        if not node.get('text', '').startswith(('SEEN:', 'INFERRED:')):
            continue
        cell = next(c for c in cells if node['path'].startswith(c['path'] + '/'))
        x, y, width, height = node['rect']
        left, top, cell_width, cell_height = cell['rect']
        assert left - 1 <= x and x + width <= left + cell_width + 1, 'Text overlaps the next column'
        assert top - 1 <= y and y + height <= top + cell_height + 1, 'Cell clips its finding'
    print(size + ': report cells wrap within columns', flush=True)
print('Artifacts:', output)
