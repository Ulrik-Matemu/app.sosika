import AdminRecipesQueue from "../AdminRecipesQueue";
import { PageHeader } from "../../../components/admin/ui";

export default function RecipesSection() {
  return (
    <>
      <PageHeader title="Recipes" description="Review submitted and AI-generated recipes before they're published." />
      <AdminRecipesQueue embedded />
    </>
  );
}
