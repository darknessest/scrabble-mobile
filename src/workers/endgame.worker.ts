import { scan, type ScanReply, type ScanRequest } from './scan';

self.onmessage = (event: MessageEvent<ScanRequest>) => {
  const reply: ScanReply = { id: event.data.id, result: scan(event.data) };
  self.postMessage(reply);
};
