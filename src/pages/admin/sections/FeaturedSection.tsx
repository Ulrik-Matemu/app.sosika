import { FeaturedItemsManager } from "../../../components/admin/FeaturedItemsManager";
import { PageHeader } from "../../../components/admin/ui";

export default function FeaturedSection() {
  return (
    <>
      <PageHeader title="Featured" description="The items in the customer app's featured carousel." />
      <FeaturedItemsManager />
    </>
  );
}
