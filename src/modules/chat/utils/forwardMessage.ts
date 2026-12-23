import { api } from '@/shared/api';
import type { ChatAttachment, ChatImage, ChatMessage, SignalTarget } from '@/shared/types';

/** 기록에 그림이 저장 경로 없이 data URL 로만 남은 경우, 저장소에 다시 올려 경로를 얻는다. */
async function uploadInlineImages(images: ChatImage[]): Promise<ChatAttachment[]> {
  if (images.length === 0) return [];
  const formData = new FormData();
  for (const [index, image] of images.entries()) {
    const blob = await (await fetch(image.data as string)).blob();
    const extension = blob.type.split('/')[1]?.split('+')[0] || 'png';
    formData.append('files', new File([blob], image.name || `image-${index + 1}.${extension}`, { type: blob.type }));
  }
  const response = await api.assets.uploadFiles(formData);
  const body = await response.json();
  if (!response.ok || !Array.isArray(body?.attachments) || body.attachments.length !== images.length) {
    throw new Error('Failed to upload the images to forward');
  }
  return body.attachments;
}

/** 받는 대화에서 고른 권한. 채팅 화면이 대화를 열 때와 같은 순서로 찾는다. */
function readTargetPermissionMode(target: SignalTarget): string | undefined {
  return localStorage.getItem(`permissionMode-${target.sessionId}`)
    ?? localStorage.getItem(`permissionMode-last-${target.provider}`)
    ?? undefined;
}

/** 보낸 글을 그림·파일째 다른 대화에 넣는다. 하나라도 못 옮기면 아무것도 보내지 않고 던진다. */
export async function forwardMessage(message: ChatMessage, target: SignalTarget): Promise<void> {
  const images = message.images ?? [];
  const stored = [...images, ...(message.files ?? [])].filter((attachment) => attachment.path);
  const inline = images.filter((image) => !image.path && image.data);
  const attachments = [
    ...stored.map(({ path, name, mimeType, size }) => ({ path, name, mimeType, size })),
    ...await uploadInlineImages(inline),
  ];
  const response = await api.scheduledMessages.forward({
    sessionId: target.sessionId,
    content: String(message.content ?? ''),
    attachments,
    permissionMode: readTargetPermissionMode(target),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
}
