/** Как worker-ai режет расшифровку на фразы: один голос, до точки или паузы. */
export function phrasesFrom(words) {
  const out = [];
  let from = 0;
  for (let n = 1; n <= words.length; n++) {
    const [a, b] = [words[n - 1], words[n]];
    if (b && b[3] === a[3] && b[0] - a[1] < 0.7 * 240_000 && !/[.!?]$/.test(a[2])) continue;
    const own = words.slice(from, n);
    out.push({ from: own[0][0], to: a[1], text: own.map((w) => w[2]).join(' '), speaker: a[3], words: [from, n] });
    from = n;
  }
  return out;
}
