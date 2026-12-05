export interface MediaSelection {
  source: 'camera' | 'screen';
  microphone: boolean;
}

export interface CapturedMedia {
  stream: MediaStream;
  selection: MediaSelection;
}

export function isMediaSelection(value: unknown): value is MediaSelection {
  return typeof value === 'object' && value !== null
    && 'source' in value && (value.source === 'camera' || value.source === 'screen')
    && 'microphone' in value && typeof value.microphone === 'boolean';
}

export async function captureMedia(selection: MediaSelection): Promise<MediaStream> {
  if (selection.source === 'camera') {
    return navigator.mediaDevices.getUserMedia({ video: true, audio: selection.microphone });
  }
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
  try {
    if (selection.microphone) {
      const audio = await navigator.mediaDevices.getUserMedia({ audio: true });
      audio.getAudioTracks().forEach(track => stream.addTrack(track));
    }
    return stream;
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    throw error;
  }
}
