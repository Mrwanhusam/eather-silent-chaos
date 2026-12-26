import h from "../functions/order-edit.js";
import { adapt } from "../lib/http.js";
const a = adapt(h);
export const GET = a.GET;
export const POST = a.POST;
