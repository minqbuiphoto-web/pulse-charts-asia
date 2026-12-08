export type TimedLyric = {
  time: number;
  end: number;
  vietnamese: string;
  original: string;
  literal: string;
};

// Use unchanged lines as anchors so inserting a verse cannot shift later cues.
export function applyLyricEdits(rows: TimedLyric[], lines: string[], duration: number) {
  if (!lines.length || !rows.length) return rows;
  const n = rows.length, m = lines.length;
  const matches = Array.from({length: n + 1}, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      matches[i][j] = rows[i].vietnamese === lines[j]
        ? 1 + matches[i + 1][j + 1]
        : Math.max(matches[i + 1][j], matches[i][j + 1]);
    }
  }

  const result: TimedLyric[] = [];
  let oldStart = 0, newStart = 0;
  function applyBlock(oldEnd: number, newEnd: number) {
    const kept = Math.min(oldEnd - oldStart, newEnd - newStart);
    for (let k = 0; k < kept; k++) {
      result.push({...rows[oldStart + k], vietnamese: lines[newStart + k]});
    }
    const extra = newEnd - newStart - kept;
    if (!extra) return;
    const start = result[result.length - 1]?.end ?? 0;
    const end = rows[oldEnd]?.time ?? duration;
    const step = (end - start) / extra;
    if (!Number.isFinite(step) || step < 0.05) {
      throw new Error(`Chưa đủ khoảng trống cho câu “${lines[newStart + kept]}”. Hãy chỉnh mốc bên cạnh rồi áp dụng lại. Timeline cũ vẫn được giữ.`);
    }
    for (let k = 0; k < extra; k++) {
      result.push({time: start + step * k, end: k + 1 === extra ? end : start + step * (k + 1),
        vietnamese: lines[newStart + kept + k], original: "", literal: ""});
    }
  }

  let i = 0, j = 0;
  while (i < n && j < m) {
    if (rows[i].vietnamese === lines[j]) {
      applyBlock(i, j);
      result.push(rows[i]);
      oldStart = ++i;
      newStart = ++j;
    } else if (matches[i + 1][j] >= matches[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  applyBlock(n, m);
  return result;
}
