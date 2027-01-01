// SPDX-License-Identifier: MIT
import { View } from "gpui-kit";
import { SnapshotView } from "./snapshot-view.js";

export default class SessionRecovery extends View {
  init() { this.list = new SnapshotView(); }
  render() { return this.list.render(); }
}
