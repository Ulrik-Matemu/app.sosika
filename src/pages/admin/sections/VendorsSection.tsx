import VendorManager from "../../../components/admin/VendorManager";
import { PageHeader } from "../../../components/admin/ui";

export default function VendorsSection() {
  return (
    <>
      <PageHeader title="Vendors" description="Approve vendors, open or close them, and add vendors and menu items." />
      <VendorManager />
    </>
  );
}
