/* oxlint-disable react/no-array-index-key -- A message may contain repeated attachment URLs. */
import type { FileUIPart } from "@ai-chat/shared/chat/ui";
import { BotIcon, CircleAlertIcon, CircleSlashIcon, FileTextIcon, ImageOffIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { LocalImagePreview } from "../chat-textarea/token-chip";
import { extractNameFromUrl, ImageLightboxProvider, ImageLightboxTrigger } from "../image-lightbox";
import { Progress } from "../ui/progress";

import { buildAttachmentUrl, buildImageThumbnailUrl, toRawFileUrl } from "@/lib/assets/urls";
import { type SendingUpload, useMessageSendingUploads, useSendingUpload } from "@/lib/chat/sending-uploads";
import type { ChatMessage } from "@/lib/types";
import { cn } from "@/lib/utils";

type ChatFilePart = ChatMessage["parts"][number] & FileUIPart;
type AttachmentImageLoadState = "loading" | "loaded" | "error";

type MessageAttachmentsDisplayProps = React.ComponentPropsWithoutRef<"div"> & {
  messageId: string;
  role: ChatMessage["role"];
  parts: ChatFilePart[];
  attachments: ChatMessage["attachments"];
  /** Files added to the message that it doesn't show as saved yet: uploading, or failed to. */
  pendingUploads?: ReadonlyArray<SendingUpload>;
};

const NO_PENDING_UPLOADS: ReadonlyArray<SendingUpload> = [];
const MESSAGE_THUMBNAIL_TRANSFORM = "tr=w-320,h-320,c-at_max,f-auto,q-70";
const MESSAGE_ATTACHMENT_SIZE_PX = 160;
/** How long a loaded thumbnail takes to fade in over the local preview, which then goes. */
export const THUMBNAIL_FADE_MS = 200;

function getAttachmentThumbnailUrl(url: string): string {
  return buildImageThumbnailUrl(url, MESSAGE_THUMBNAIL_TRANSFORM);
}

export function MessageAttachmentsDisplay({
  messageId,
  parts,
  attachments,
  role,
  pendingUploads = NO_PENDING_UPLOADS,
  className,
  ...props
}: MessageAttachmentsDisplayProps) {
  if (parts.length === 0 && pendingUploads.length === 0) return null;

  const attachmentBytesByUrl = new Map<string, number>();
  // An added file's attachment keeps its tray id, so its tile can preview the local file.
  const uploadIdByUrl = new Map<string, string>();
  for (const attachment of attachments) {
    const attachmentUrl = buildAttachmentUrl(attachment.path, attachment.mimeType);
    attachmentBytesByUrl.set(attachmentUrl, attachment.size);
    uploadIdByUrl.set(attachmentUrl, attachment.id);
  }

  const imageParts = parts.filter((part) => part.mediaType.includes("image"));
  const imageIndexByUrl = new Map<string, number>();
  const images = imageParts.map((part, index) => {
    const fullImageUrl = toRawFileUrl(part.url);
    const bytes = attachmentBytesByUrl.get(part.url);

    imageIndexByUrl.set(part.url, index);

    return {
      src: fullImageUrl,
      thumbnailSrc: getAttachmentThumbnailUrl(part.url),
      downloadSrc: fullImageUrl,
      alt: part.url,
      name: extractNameFromUrl(part.url),
      bytes,
    };
  });

  return (
    <div className={cn("flex max-w-full flex-col gap-2", className)} {...props}>
      {role === "assistant" && (
        <span className="inline-flex w-max items-center gap-1.5 rounded-full border border-border/70 px-2 py-0.5 text-xs text-muted-foreground">
          <BotIcon aria-hidden="true" className="size-3.5" />
          AI generated
        </span>
      )}

      <div className="flex max-w-full gap-2 overflow-x-auto overscroll-x-contain">
        <ImageLightboxProvider images={images}>
          {parts.map((part, index) => {
            const isImage = part.mediaType.includes("image");

            if (!isImage) {
              return (
                <div
                  key={`${messageId}-attachment-${index}`}
                  className="flex size-28 shrink-0 items-center justify-center rounded-xl border bg-muted/40 text-muted-foreground sm:size-40"
                >
                  <FileTextIcon />
                </div>
              );
            }

            const imageIndex = imageIndexByUrl.get(part.url) ?? -1;
            const thumbnailUrl = getAttachmentThumbnailUrl(part.url);

            if (imageIndex < 0) {
              return (
                <div
                  key={`${messageId}-attachment-${index}`}
                  className="size-28 shrink-0 overflow-hidden rounded-xl border sm:size-40"
                >
                  <AttachmentImageThumbnail
                    key={thumbnailUrl}
                    src={thumbnailUrl}
                    alt={extractNameFromUrl(part.url) ?? "Attachment image"}
                    uploadId={uploadIdByUrl.get(part.url)}
                  />
                </div>
              );
            }

            return (
              <ImageLightboxTrigger index={imageIndex} key={`${messageId}-attachment-${index}`}>
                <div className="size-28 shrink-0 overflow-hidden rounded-xl border sm:size-40">
                  <AttachmentImageThumbnail
                    key={thumbnailUrl}
                    src={thumbnailUrl}
                    alt={extractNameFromUrl(part.url) ?? "Attachment image"}
                    uploadId={uploadIdByUrl.get(part.url)}
                  />
                </div>
              </ImageLightboxTrigger>
            );
          })}
        </ImageLightboxProvider>

        {pendingUploads.map((entry) => (
          <PendingUploadTile key={entry.upload.id} entry={entry} />
        ))}
      </div>
    </div>
  );
}

/** The held files of `message` that it doesn't show as saved attachments yet. */
export function usePendingUploads(message: Pick<ChatMessage, "messageId" | "attachments">) {
  const held = useMessageSendingUploads(message.messageId);
  if (held.length === 0) return held;

  // A saved file can take a moment to reach the message after its upload is marked sent, so a
  // held file is shown until the message has it, not just until then.
  const savedIds = new Set(message.attachments.map((attachment) => attachment.id));
  return held.filter((entry) => !savedIds.has(entry.upload.id));
}

const attachmentTileClassName = "relative size-28 shrink-0 overflow-hidden rounded-xl border sm:size-40";

/**
 * A file of the message still uploading, or not sent with it, previewed from the local file. One
 * that failed reads "Upload failed"; one that wasn't sent because the send was stopped, or another
 * file failed, reads "Not sent", without the failure's alarm.
 */
function PendingUploadTile({ entry }: { entry: SendingUpload }) {
  const { upload, status, progress } = entry;
  const name = upload.file.name;
  const failed = status === "failed";
  const cancelled = status === "cancelled";
  const uploading = status === "uploading";

  return (
    <div
      data-slot="message-pending-attachment"
      data-status={status}
      title={failed ? `${name} wasn't uploaded` : cancelled ? `${name} wasn't sent` : name}
      className={cn(attachmentTileClassName, "bg-muted/40", failed && "border-destructive/60")}
    >
      {upload.type === "image" ? (
        <LocalImagePreview
          file={upload.file}
          className={cn(
            "size-full transition-opacity duration-200",
            uploading && "opacity-70",
            (failed || cancelled) && "opacity-40 grayscale",
          )}
        />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-2 px-3 text-muted-foreground">
          <FileTextIcon aria-hidden="true" />
          <span className="w-full truncate text-center text-xs">{name}</span>
        </div>
      )}

      {uploading && (
        <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-black/45 to-transparent px-2.5 pt-6 pb-2.5">
          <Progress
            value={Math.round((progress ?? 0) * 100)}
            aria-label={`Uploading ${name}`}
            className="[&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-track]]:bg-white/30 [&_[data-slot=progress-indicator]]:bg-white"
          />
        </div>
      )}

      {failed && (
        <output className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-background/60 px-2 text-center text-xs font-medium text-destructive">
          <CircleAlertIcon aria-hidden="true" className="size-5" />
          Upload failed
        </output>
      )}

      {cancelled && (
        <output className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-background/60 px-2 text-center text-xs font-medium text-muted-foreground">
          <CircleSlashIcon aria-hidden="true" className="size-5" />
          Not sent
        </output>
      )}
    </div>
  );
}

type AttachmentImageThumbnailProps = {
  src: string;
  alt: string;
  /** The tray id of the file it was uploaded from, previewed while the thumbnail loads. */
  uploadId?: string;
};

function AttachmentImageThumbnail({ src, alt, uploadId }: AttachmentImageThumbnailProps) {
  const [loadState, setLoadState] = useState<AttachmentImageLoadState>("loading");
  // Taken once, so the preview stays put if the held file is let go of before the thumbnail loads.
  const held = useSendingUpload(uploadId);
  const [localFile, setLocalFile] = useState(() =>
    held?.upload.type === "image" ? held.upload.file : undefined,
  );

  // Once the thumbnail covers it, the local preview goes: under see-through pixels it would show
  // through, and it holds the full-size file in memory.
  const covered = loadState === "loaded" && localFile !== undefined;
  useEffect(() => {
    if (!covered) return undefined;
    const timer = setTimeout(() => setLocalFile(undefined), THUMBNAIL_FADE_MS + 100);
    return () => clearTimeout(timer);
  }, [covered]);

  return (
    <div className="relative size-full overflow-hidden">
      {loadState === "error" ? (
        <div className="absolute inset-0 flex items-center justify-center bg-muted">
          <ImageOffIcon className="size-5 text-muted-foreground" aria-hidden="true" />
        </div>
      ) : localFile ? (
        // Kept under the thumbnail, which fades in over it, so the image never blanks in between.
        <LocalImagePreview file={localFile} className="absolute inset-0 size-full" />
      ) : (
        loadState === "loading" && <div className="absolute inset-0 animate-pulse bg-muted" aria-hidden="true" />
      )}

      <img
        src={src}
        alt={alt}
        className={cn(
          "relative aspect-square size-full object-cover object-center transition-opacity",
          loadState === "loaded" ? "opacity-100" : "opacity-0",
        )}
        loading="lazy"
        decoding="async"
        fetchPriority="low"
        style={{ transitionDuration: `${THUMBNAIL_FADE_MS}ms` }}
        width={MESSAGE_ATTACHMENT_SIZE_PX}
        height={MESSAGE_ATTACHMENT_SIZE_PX}
        onLoad={() => setLoadState("loaded")}
        onError={() => setLoadState("error")}
      />
    </div>
  );
}
