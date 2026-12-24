import { redirect } from "next/navigation";

/** Links in earlier owner messages point here. The browser carries their "#account=" part over to the new address. */
export default function OldAccountsPage() { redirect("/customers/new"); }
