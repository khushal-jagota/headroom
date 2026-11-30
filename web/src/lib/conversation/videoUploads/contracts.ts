/** Mirrors conversation/video_uploads/contracts.py. Video bytes never enter JSON sends. */
export type UploadDestination = {
  kind: "chief" | "manager" | "ticket" | "conversation";
  id: string;
  expected_conversation_id: string | null;
};
export type VideoUploadStatus = {
  upload_id: string;
  destination: UploadDestination;
  filename: string;
  byte_count: number;
  received_bytes: number;
  state: "reserved" | "transferring" | "ready" | "admitted" | "linked" | "failed" | "cancelled";
  media_type: string | null;
  expires_at: number;
  error: string | null;
};
export type VideoUploadAdapter = {
  reserve(destination: UploadDestination, file: File, signal: AbortSignal): Promise<VideoUploadStatus>;
  transfer(uploadId: string, file: File, signal: AbortSignal, progress: (bytes: number) => void): Promise<VideoUploadStatus>;
  status(uploadId: string): Promise<VideoUploadStatus>;
  cancel(uploadId: string): Promise<void>;
};
export type PendingVideo = {
  id: number;
  fileName: string;
  byteCount: number;
  mediaType: string;
  destination: UploadDestination;
  uploadId?: string;
  phase: "uploading" | "validating" | "ready" | "failed" | "interrupted";
  receivedBytes: number;
  error?: string;
  /** Memory only: never included by the persistence serializer. */
  file?: File;
  /** Browser-local raster preview; never persisted. */
  previewUrl?: string;
  /** Browser-local video, for the sent message's first frame; never persisted. */
  localVideoUrl?: string;
  /** A picture's or video's size as this browser shows it, read from the file at attach
   *  time. It goes out with the upload piece, so the sent message keeps this box. */
  width?: number;
  height?: number;
};
export type ComposerSendContext = {
  queueWhilePending?: boolean;
  messageId: string;
  sentAtUnixMilliseconds?: number;
  attachmentNames?: readonly string[];
  expectedConversationId: string | null;
  destination?: UploadDestination;
  /** The send waits in the ledger for its files or an earlier send, and goes in order. */
  wait?: boolean;
  /** Files still on their way, sent as upload pieces once they are ready. */
  uploads?: PendingVideo[];
  /** The composer state the send came from, so Edit can put it back. */
  attempt?: import("../../../components/conversation/composer/draftTransaction").ComposerSendAttempt;
};

/** The existing streamed transfer also carries images and arbitrary files. */
export type PendingAttachment = PendingVideo;
export type AttachmentUploadAdapter = VideoUploadAdapter;
export type AttachmentUploadStatus = VideoUploadStatus;
