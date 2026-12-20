import { scan, type ScanReply, type ScanRequest } from './scan';

self.onmessage = async (event: MessageEvent<ScanRequest>) => {
  const reply: ScanReply = { id: event.data.id, result: await scan(event.data) };
  self.postMessage(reply);
};
