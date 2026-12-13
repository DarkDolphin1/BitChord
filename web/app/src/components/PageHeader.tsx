import type { ReactNode } from 'react';
import { BackButton } from './BackButton';

/** The page title row (report §1, `.header-nav`), with a way back on sub-pages. */
export function PageHeader({
  title,
  back = false,
  fallback,
  trailing,
}: {
  title: string;
  back?: boolean;
  fallback?: string;
  trailing?: ReactNode;
}) {
  return (
    <div className="mx-(--body-gutter) pt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          {back && <BackButton fallback={fallback} />}
          <h1 className="min-w-0 type-header-emphasized">{title}</h1>
        </div>
        {trailing}
      </div>
    </div>
  );
}
