import { useEffect, useRef, useState } from 'react';
import { Button, MessagePlugin } from 'tdesign-react';
import { Plus } from 'lucide-react';
import { getCloudFileURLs, uploadToCloudStorage } from '../lib/cloudbase';
import { PhotoItem } from './RecordDetail';

export type PhotoDraft = string | File;
const MAX_PHOTOS = 9;
const extensions = new Map([['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']]);

// A failed save can be retried without uploading the same draft files again.
export async function uploadRecordPhotos(folder: string, photos: PhotoDraft[], uploaded: WeakMap<File, string>) {
  const ids: string[] = [];
  for (const photo of photos) {
    if (typeof photo === 'string') {
      ids.push(photo);
      continue;
    }
    let id = uploaded.get(photo);
    if (!id) {
      const url = URL.createObjectURL(photo);
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
      } catch {
        throw new Error(`无法读取图片「${photo.name}」，请重新选择`);
      } finally {
        URL.revokeObjectURL(url);
      }
      const key = Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
      id = await uploadToCloudStorage(`${folder}/${key}.${extensions.get(photo.type)}`, photo);
      if (!id?.startsWith('cloud://')) throw new Error(`图片「${photo.name}」上传失败，请重试`);
      uploaded.set(photo, id);
    }
    ids.push(id);
  }
  return ids;
}

interface Props {
  label: string;
  originals: string[];
  photos: PhotoDraft[];
  disabled: boolean;
  onChange: (photos: PhotoDraft[]) => void;
}

export function RecordPhotoEditor({ label, originals, photos, disabled, onChange }: Props) {
  const [urls, setUrls] = useState<Map<string, string>>();
  const [preview, setPreview] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const replaceIndex = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    const ids = originals.filter(id => id.startsWith('cloud://'));
    if (ids.length) {
      getCloudFileURLs(ids).then(files => {
        if (active) setUrls(new Map(files.map(file => [file.fileID, file.tempFileURL])));
      }).catch(() => { if (active) setUrls(new Map()); });
    }
    return () => { active = false; };
  }, [originals]);

  const choose = (index: number | null) => {
    if (!input.current || disabled) return;
    replaceIndex.current = index;
    input.current.multiple = index === null;
    input.current.click();
  };

  const changeFiles = (files: File[]) => {
    if (!files.length || disabled) return;
    const index = replaceIndex.current;
    if (index === null && photos.length + files.length > MAX_PHOTOS) {
      MessagePlugin.warning(`最多添加 ${MAX_PHOTOS} 张${label}`);
      return;
    }
    if (files.some(file => !extensions.has(file.type) || !file.size || file.size > 10 * 1024 * 1024)) {
      MessagePlugin.warning('请选择不超过 10 MB 的 JPG、PNG 或 WebP 图片');
      return;
    }
    onChange(index === null ? [...photos, ...files] : photos.map((p, i) => i === index ? files[0] : p));
  };

  return (
    <section className="space-y-2" aria-label={label}>
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted">{label}（{photos.length}）</span>
        <Button size="small" variant="outline" theme="primary" icon={<Plus size={14} />}
          disabled={disabled || photos.length >= MAX_PHOTOS} onClick={() => choose(null)}>添加照片</Button>
        <input hidden type="file" ref={input} accept="image/jpeg,image/png,image/webp"
          onChange={e => { changeFiles(Array.from(e.target.files || [])); e.target.value = ''; }} />
      </div>
      <div className="grid grid-cols-3 gap-3">
        {photos.map((photo, index) => (
          <div key={index} className="min-w-0">
            <Thumbnail photo={photo} urls={urls} onPreview={setPreview} />
            <div className="mt-1 flex justify-center">
              <Button size="small" variant="text" theme="primary" disabled={disabled} onClick={() => choose(index)}>替换</Button>
              <Button size="small" variant="text" theme="danger" disabled={disabled}
                onClick={() => onChange(photos.filter((_, i) => i !== index))}>移除</Button>
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-muted">最多 {MAX_PHOTOS} 张，单张不超过 10 MB，支持 JPG、PNG、WebP。保存后生效。</p>
      {preview && <PhotoPreview label={label} src={preview} onClose={() => setPreview('')} />}
    </section>
  );
}

function PhotoPreview({ label, src, onClose }: { label: string; src: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog ref={dialog} aria-label={`预览${label}`} className="m-auto rounded-lg bg-white p-3 backdrop:bg-black/70"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}>
      <img src={src} alt={`${label}预览`} className="max-h-[75vh] max-w-[85vw] object-contain" />
      <div className="mt-2 text-right"><Button variant="outline" onClick={onClose}>关闭预览</Button></div>
    </dialog>
  );
}

function Thumbnail({ photo, urls, onPreview }: {
  photo: PhotoDraft; urls?: Map<string, string>; onPreview: (url: string) => void;
}) {
  const [localUrl, setLocalUrl] = useState('');
  useEffect(() => {
    if (typeof photo === 'string') return;
    const url = URL.createObjectURL(photo);
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);
  const existing = typeof photo === 'string';
  const src = existing ? (/^https?:\/\//i.test(photo) ? photo : urls?.get(photo)) : localUrl;
  return <PhotoItem photo={existing ? photo : photo.name} loading={existing ? !urls && photo.startsWith('cloud://') : !localUrl}
    src={src} onPreview={onPreview} />;
}
