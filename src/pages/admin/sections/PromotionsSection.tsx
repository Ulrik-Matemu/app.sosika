import { PromotionsManager } from "../../../components/admin/PromotionsManager";
import { PageHeader } from "../../../components/admin/ui";

export default function PromotionsSection() {
  return (
    <>
      <PageHeader title="Promotions" description="Promo banners in the customer app." />
      <PromotionsManager />
    </>
  );
}
