import { describe, expect, jest, test } from "bun:test";

import {
  forgetSendingUploads,
  getSendingUpload,
  holdSendingUploads,
  SENT_UPLOAD_GRACE_MS,
} from "./sending-uploads";
import type { UserAttachment } from "../types";

const upload = (id: string): UserAttachment => ({ id, file: new File(["x"], `${id}.pdf`), type: "pdf" });

describe("holdSendingUploads", () => {
  test("tracks a file's progress while it uploads", () => {
    const file = upload("p1");
    const hold = holdSendingUploads("m1", [file]);
    expect(getSendingUpload("p1")).toEqual({ upload: file, messageId: "m1", status: "uploading", progress: null });

    hold.setProgress("p1", 0.5);
    expect(getSendingUpload("p1")?.progress).toBe(0.5);

    hold.markFailed();
    hold.setProgress("p1", 0.9);
    expect(getSendingUpload("p1")).toMatchObject({ status: "failed", progress: 0.5 });

    hold.release();
    expect(getSendingUpload("p1")).toBeUndefined();
  });

  test("leaves alone a file a later send held again", () => {
    const first = holdSendingUploads("m1", [upload("p2")]);
    const again = upload("p2");
    const second = holdSendingUploads("m2", [again]);

    first.setProgress("p2", 0.5);
    first.markFailed();
    first.release();
    expect(getSendingUpload("p2")).toMatchObject({ upload: again, messageId: "m2", status: "uploading" });

    second.release();
  });

  test("doesn't mark a sent file as failed", () => {
    const hold = holdSendingUploads("m1", [upload("p3")]);
    hold.markSent();
    hold.markFailed();
    expect(getSendingUpload("p3")).toMatchObject({ status: "sent", progress: 1 });
    hold.release();
  });

  test("lets go of sent files once the grace period is over", () => {
    jest.useFakeTimers();
    try {
      const hold = holdSendingUploads("m1", [upload("p4")]);
      hold.markSent();

      jest.advanceTimersByTime(SENT_UPLOAD_GRACE_MS - 1);
      expect(getSendingUpload("p4")?.status).toBe("sent");

      jest.advanceTimersByTime(1);
      expect(getSendingUpload("p4")).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  test("keeps failed files until their message is edited", () => {
    const hold = holdSendingUploads("m5", [upload("p5"), upload("p6")]);
    const other = holdSendingUploads("m6", [upload("p7")]);
    hold.markFailed();
    expect(getSendingUpload("p5")?.status).toBe("failed");

    forgetSendingUploads("m5");
    expect(getSendingUpload("p5")).toBeUndefined();
    expect(getSendingUpload("p6")).toBeUndefined();
    expect(getSendingUpload("p7")?.messageId).toBe("m6");

    other.release();
  });
});
