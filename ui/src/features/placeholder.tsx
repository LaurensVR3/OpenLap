import { useTranslation } from 'react-i18next';
import { Construction, type LucideIcon } from 'lucide-react';
import { EmptyState } from '@/components/common/EmptyState';
import { Page, PageHeader } from '@/components/shell/PageHeader';

/** A tab whose 2.0 version is still being built. */
export function PlaceholderPage({ page, icon }: { page: string; icon: LucideIcon }) {
  const { t } = useTranslation();
  return (
    <Page header={<PageHeader icon={icon} title={t(`pages.${page}.title`)} subtitle={t(`pages.${page}.subtitle`)} />}>
      <EmptyState icon={Construction} title={t(`pages.${page}.title`)} description={t('common.comingSoon')} />
    </Page>
  );
}
