// Stand-in for the sign-in, fullscreen, frame and folder windows. It speaks the
// same private protocol as scripts/native and reports what it was asked to do.
import { createInterface } from 'node:readline';

const [, , site, kind, ...args] = process.argv;
const report = (data) => fetch(site + '/__window', { method: 'POST', body: JSON.stringify({ kind, ...data }) }).then((r) => r.json());
if (kind === 'open') await report({ args });
else if (kind === 'login') {
  const user = await report({});
  await new Promise((resolve) => process.stdin.once('data', resolve));
  console.log('ready');
  if (user.cancel) console.log('cancel');
  else {
    console.log(JSON.stringify(user));
    await new Promise((resolve) => process.stdin.once('data', resolve));
  }
  process.stdin.pause();
} else {
  for await (const line of createInterface({ input: process.stdin })) {
    console.log((await report({ input: JSON.parse(line) })).answer);
    break;
  }
  process.stdin.pause();
}
