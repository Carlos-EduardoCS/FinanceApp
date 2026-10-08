let nextFieldId = 0;

/** Apply the same accessible floating label to static forms and dynamically opened forms. */
export function enhanceFields(root = document) {
  for (const control of root.querySelectorAll("input, select, textarea")) {
    if (
      ["hidden", "file", "checkbox", "radio", "button", "submit"].includes(control.type) ||
      control.closest(".input-container")
    )
      continue;
    let source = control.labels?.[0];
    const text = source
      ? [...source.childNodes]
          .filter(
            (node) =>
              node.nodeType === 3 || (node.nodeType === 1 && node.classList.contains("sr-only")),
          )
          .map((node) => node.textContent)
          .join(" ")
          .trim()
      : control.getAttribute("aria-label") || control.placeholder || "";
    if (!text) continue;
    if (source?.contains(control)) {
      const field = document.createElement("div");
      for (const attribute of source.attributes)
        if (attribute.name !== "for") field.setAttribute(attribute.name, attribute.value);
      while (source.firstChild) field.append(source.firstChild);
      source.replaceWith(field);
      for (const node of [...field.childNodes]) {
        if (node.nodeType === 3 || (node.nodeType === 1 && node.classList.contains("sr-only")))
          node.remove();
      }
      source = null;
    }
    source?.remove();
    if (!control.id) control.id = `floating-field-${++nextFieldId}`;
    const container = document.createElement("div");
    container.className = "input-container";
    if (control.closest(".input-wrap, .search-field")) container.classList.add("with-icon");
    if (control.tagName === "SELECT" || ["date", "month", "color", "number"].includes(control.type))
      container.classList.add("fixed-label");
    else if (!control.placeholder) control.placeholder = " ";
    const label = document.createElement("label");
    label.htmlFor = control.id;
    label.className = "label";
    label.textContent = text;
    const underline = document.createElement("div");
    underline.className = "underline";
    underline.setAttribute("aria-hidden", "true");
    control.before(container);
    container.append(control, label, underline);
  }
}
