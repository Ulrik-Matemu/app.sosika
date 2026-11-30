import FreeDeliveryManager from "../../../components/admin/FreeDeliveryManager";
import { PageHeader } from "../../../components/admin/ui";

export default function FreeDeliverySection() {
  return (
    <>
      <PageHeader title="Free delivery" description="The global free-delivery switch and customers' free-delivery passes." />
      <FreeDeliveryManager />
    </>
  );
}
