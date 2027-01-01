import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { transcriptStreamer } from '../transcript-streamer';

const line = (id: string) => JSON.stringify({ type: 'user', uuid: id, message: { content: id } }) + '\n';

it('sends a line that was read while half written once it is complete', async () => {
  const file = path.join(os.homedir(), 'transcript.jsonl');
  fs.writeFileSync(file, line('first'));
  await transcriptStreamer.fetchHistory(file, 0, 10, true);
  const received: string[] = [];
  transcriptStreamer.on('update', ({ entry }) => received.push(entry.id));
  transcriptStreamer.subscribeToUpdates('s', file);
  const pause = () => new Promise((resolve) => setTimeout(resolve, 1_000));
  await pause();
  const second = line('second');
  fs.appendFileSync(file, second.slice(0, 20));
  await pause();
  fs.appendFileSync(file, second.slice(20) + line('third'));
  await pause();
  transcriptStreamer.cleanup();
  expect(received).toEqual(['second', 'third']);
});
