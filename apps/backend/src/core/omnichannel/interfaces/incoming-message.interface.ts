export interface AgentResponse {
  text: string;
  images: { url: string; caption: string }[];
  videos?: { url: string; caption: string }[];
  order?: any;
  lead?: {
    customerName?: string;
    perumahan?: string;
    tipeUnit?: string;
    hargaUnit?: number;
    status?: string;
    notes?: string;
  };
}

export interface IncomingMessage {
  senderId: string;
  text: string;
  provider: 'TELEGRAM' | 'WAHA';
  mediaUrls?: string[];
  audioUrl?: string;
  sessionName?: string;
  tenantId?: string;
  inboundMessages?: { id: string; text: string }[];
  inboundClaimed?: boolean;
  replyCallback: (response: AgentResponse) => Promise<void>;
}
