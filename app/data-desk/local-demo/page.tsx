import Link from "next/link";
import LocalCatalogReview from "../local-review";
export default function DataDeskLocalDemo(){
  if(process.env.NEXT_PUBLIC_R6_TEST_MODE!=="true")return <main className="shell"><p>Local test tools are unavailable in this build.</p><Link href="/data-desk/">Return to Data Desk</Link></main>;
  return <LocalCatalogReview/>;
}
