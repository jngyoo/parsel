import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { workspace } from "./api";
import MyWorkspace from "./MyWorkspace";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<StrictMode>{workspace === "mine" ? <MyWorkspace /> : <App />}</StrictMode>);
