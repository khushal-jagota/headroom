<script lang="ts">
  import "./pageList.css";
  const paths = {
    inbox: "M3 13l3-9h12l3 9v6H3zM3 13h5l2 3h4l2-3h5",
    agent: "M5 6h14a2 2 0 0 1 2 2v10H3V8a2 2 0 0 1 2-2ZM12 6V3M8 11v2m8-2v2",
    clock: "M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M12 7v5l3 2",
    box: "M4 8v12h16V8M3 4h18v4H3zM10 12h4",
    check: "M5 12l4 4L19 6",
    folder: "M3 6q0-2 2-2h5l2 3h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2Z",
    flag: "M5 21V4M5 4h13l-3 4.5 3 4.5H5",
    folderOpen: "M3 18V6q0-2 2-2h5l2 3h7q2 0 2 2M3 19l3-8h16l-3 9H4z",
    file: "M6 2h8l5 5v15H5V2zM14 2v6h5M8 12h8M8 16h6",
    html: "M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
    csv: "M3 4h18v16H3zM3 10h18M3 15h18M11 10v10",
    eye: "M2 12Q12 -3 22 12Q12 27 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
    search: "M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0",
    next: "M9 6l6 6-6 6"
  };
  let { name }: { name: keyof typeof paths } = $props();
</script>
<svg aria-hidden="true" viewBox="0 0 24 24" class:next={name === "next"}><path d={paths[name]} /></svg>
<style>
  svg { display:block; flex:none; width:var(--cv-mark-slot); height:var(--cv-mark-slot); stroke:currentColor; fill:none; stroke-width:1.55; stroke-linecap:round; stroke-linejoin:round; }
  .next { width:var(--button-icon); height:var(--button-icon); color:var(--cv-system-ink); }
</style>
