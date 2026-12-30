import { Button } from 'tdesign-react';

export function LoadError({ message, retry, loading }: {
  message: string;
  retry: () => void;
  loading?: boolean;
}) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md bg-red-50 px-4 py-3 text-sm text-red-700">
      <span className="min-w-0 flex-1 break-words">{message}</span>
      <Button size="small" variant="outline" loading={loading} onClick={retry}>重试</Button>
    </div>
  );
}
