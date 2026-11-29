// Conteúdo das fases. Cada fase tem três níveis de alvo:
//   words    - palavras-chave curtas
//   exprs    - expressões e comandos (uma por linha)
//   snippets - funções pequenas; digitadas rápido, disparam o combo
// cps = caracteres por segundo que a fase exige; seconds = duração da onda.

const ws = (s) => s.trim().split(/\s+/);
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const raw = String.raw;

export const STAGES = [
  {
    id: 'html', name: 'HTML', color: '#ff9166', cps: 2.0, seconds: 45,
    words: ws(raw`
      <div> <span> <head> <body> <main> <nav> <h1> <p> <a> <ul> <li> <img> <form>
      <input> <button> <table> <footer> <header> <section> <label> <script> <title>
      </div> </p> </ul> <br> href class alt src id type name value lang rel charset
      viewport placeholder disabled required DOCTYPE aria-label role target width
      height data-id
    `),
    exprs: lines(raw`
      <a href="#">
      <img alt="">
      <html lang="en">
      <!DOCTYPE html>
      <meta charset="utf-8">
      <input type="text">
      class="btn"
      id="app"
      <br />
      rel="stylesheet"
      type="submit"
      <h1>Hello</h1>
      <p>text</p>
      target="_blank"
      <div id="root">
      aria-hidden="true"
    `),
    snippets: lines(raw`
      <a href="/home">Home</a>
      <button type="submit">OK</button>
      <img src="logo.png" alt="logo">
      <script src="app.js"></script>
      <link rel="stylesheet" href="app.css">
    `),
  },
  {
    id: 'css', name: 'CSS', color: '#7ab8ff', cps: 2.3, seconds: 50,
    words: ws(raw`
      color margin padding display flex grid border width height position absolute
      relative z-index opacity @media :root font-size gap none block inline auto
      1rem 100% #fff .btn #app ::before :hover solid center overflow hidden cursor
      pointer transform transition
    `),
    exprs: lines(raw`
      display: flex;
      margin: 0 auto;
      color: #333;
      padding: 1rem;
      gap: 8px;
      width: 100%;
      z-index: 10;
      border: 1px solid;
      position: sticky;
      font-weight: 700;
      var(--accent)
      rgb(0 0 0 / 50%)
      calc(100% - 2rem)
      a:hover
      .card > p
      @media (min-width: 768px)
      justify-content: center;
      align-items: center;
      box-sizing: border-box;
      opacity: 0.5;
    `),
    snippets: lines(raw`
      .btn:hover { opacity: 0.8; }
      * { box-sizing: border-box; }
      .row { display: flex; gap: 1rem; }
      :root { --accent: #0af; }
      body { margin: 0; font: 16px sans-serif; }
      .grid { display: grid; gap: 8px; }
    `),
  },
  {
    id: 'js', name: 'JavaScript', color: '#f2d94e', cps: 2.7, seconds: 50,
    words: ws(raw`
      const let function return async await import export class this null undefined
      typeof new throw try catch => === !== && || ?? ...args map filter reduce
      forEach console JSON Promise fetch document window true false while switch
      break default yield static
    `),
    exprs: lines(raw`
      console.log(x)
      const x = 1;
      let i = 0;
      () => {}
      x => x * 2
      arr.map(fn)
      JSON.parse(s)
      await fetch(url)
      i++
      a ?? b
      obj?.key
      [...arr]
      { ...obj }
      typeof x === "string"
      arr.length
      export default App;
      import fs from "fs";
      new Map()
      x !== null
      if (!ok) return;
      for (const x of xs)
      Object.keys(o)
      setTimeout(fn, 0)
      throw new Error()
      arr.filter(Boolean)
      Promise.all(ps)
    `),
    snippets: lines(raw`
      const sum = (a, b) => a + b;
      function add(a, b) { return a + b; }
      const res = await fetch(url);
      arr.reduce((a, b) => a + b, 0)
      const { data } = await res.json();
      export const id = (x) => x;
      for (let i = 0; i < n; i++) {}
      try { run(); } catch (e) { log(e); }
    `),
  },
  {
    id: 'git', name: 'Git', color: '#c9a0ff', cps: 3.0, seconds: 55,
    words: ws(raw`
      commit push pull fetch merge rebase stash branch checkout clone status diff
      log tag HEAD origin main remote bisect blame switch restore --amend HEAD~1
      .gitignore init add revert reflog upstream cherry-pick
    `),
    exprs: lines(raw`
      git status
      git add .
      git commit -m "fix"
      git push origin main
      git pull --rebase
      git checkout -b dev
      git stash pop
      git log --oneline
      git diff HEAD~1
      git rebase -i HEAD~3
      git fetch --all
      git switch -c feat
      git tag v1.0.0
      git remote -v
      commit -m "wip"
      push -u origin dev
      rebase --continue
      stash -u
      add -p
      log -p -2
      diff --staged
      fetch --prune
      checkout main
      merge --abort
      pull origin main
      branch -d old
      cherry-pick abc123
      restore --staged .
      bisect start
      clone --depth 1
      blame app.js
    `),
    snippets: lines(raw`
      git commit -am "fix: typo in readme"
      git push --set-upstream origin feat
      git log --oneline --graph --all
      git rebase --onto main dev feat
      git stash && git pull && git stash pop
      git checkout -b fix/login origin/main
    `),
  },
  {
    id: 'python', name: 'Python', color: '#7fd1b9', cps: 3.3, seconds: 55,
    words: ws(raw`
      def return import from class self None True False lambda yield with as elif
      else except finally raise pass async await print range len dict list tuple
      str int __init__ __name__ in not is global assert while break continue zip
      enumerate
    `),
    exprs: lines(raw`
      print(x)
      def main():
      import os
      from typing import Any
      if x is None:
      for i in range(10):
      len(items)
      x = [1, 2, 3]
      lambda x: x * 2
      with open(path) as f:
      self.name = name
      return None
      except ValueError:
      f"{name}!"
      d.get(key, 0)
      [x for x in xs]
      import numpy as np
      @staticmethod
      x: int = 0
      raise KeyError(k)
      if not ok:
      items.append(x)
      while True:
      " ".join(words)
      @dataclass
    `),
    snippets: lines(raw`
      def add(a, b): return a + b
      if __name__ == "__main__":
      squares = [x * x for x in range(10)]
      with open("data.txt") as f: s = f.read()
      for i, x in enumerate(items): print(i, x)
      def greet(name): return f"Hi, {name}"
      total = sum(x for x in xs if x > 0)
    `),
  },
  {
    id: 'sql', name: 'SQL', color: '#ffb3d1', cps: 3.5, seconds: 55,
    words: ws(raw`
      SELECT FROM WHERE JOIN INSERT UPDATE VALUES LIMIT COUNT(*) DISTINCT HAVING
      INDEX UNION AS ON AND OR IN LIKE BETWEEN DESC ASC CREATE ALTER VIEW BEGIN
      COMMIT ROLLBACK EXISTS OFFSET VARCHAR INTEGER DEFAULT
    `),
    exprs: lines(raw`
      SELECT * FROM users
      WHERE id = 1
      ORDER BY name ASC
      LIMIT 10 OFFSET 20
      COUNT(*) AS total
      GROUP BY user_id
      JOIN orders o ON o.id = 1
      WHERE age >= 18
      INSERT INTO logs
      SET name = 'Ana'
      VALUES (1, 'a')
      LIKE '%dev%'
      IS NOT NULL
      id SERIAL PRIMARY KEY
      BEGIN;
      COMMIT;
      HAVING COUNT(*) > 1
      IN (1, 2, 3)
      UPDATE users SET
      LEFT JOIN teams t
      NOT NULL
      INNER JOIN
    `),
    snippets: lines(raw`
      SELECT id, name FROM users WHERE id = 1;
      INSERT INTO users (name) VALUES ('Ana');
      SELECT COUNT(*) FROM orders GROUP BY id;
      UPDATE users SET active = 1 WHERE id = 7;
      CREATE INDEX idx_email ON users (email);
      SELECT * FROM logs ORDER BY ts DESC;
    `),
  },
  {
    id: 'ts', name: 'TypeScript', color: '#9fb4ff', cps: 3.8, seconds: 60,
    words: ws(raw`
      interface type enum readonly keyof typeof extends implements unknown never
      any string number boolean void Partial Record Pick Omit infer satisfies
      declare namespace abstract private public string[] <T> Promise<T> is asserts
      tsconfig strict
    `),
    exprs: lines(raw`
      type Id = string;
      x as unknown
      let n: number;
      Record<string, T>
      Partial<User>
      keyof typeof obj
      T extends object
      readonly id: string;
      Promise<void>
      Array<number>
      name?: string
      export type { User };
      Pick<User, "id">
      Omit<Props, "ref">
      x satisfies Config
      enum Role { Admin }
      string | null
      import type { A } from "a";
      as const
      (e: Error) => void
    `),
    snippets: lines(raw`
      interface User { id: number; name: string }
      type Fn<T> = (x: T) => Promise<T>;
      function id<T>(x: T): T { return x; }
      const xs: number[] = [1, 2, 3];
      type Keys = keyof typeof config;
      const add = (a: number, b: number) => a + b;
    `),
  },
  {
    id: 'go', name: 'Go', color: '#6fe3f2', cps: 4.1, seconds: 60,
    words: ws(raw`
      func package import defer go chan select struct interface map range nil var
      const type return err error string int64 []byte make append len panic recover
      fmt ctx := <-ch switch case fallthrough default break uint8 bool float64 main
      sync context
    `),
    exprs: lines(raw`
      package main
      import "fmt"
      func main() {
      if err != nil {
      return err
      x := 42
      defer f.Close()
      go worker(ch)
      ch <- v
      v := <-ch
      make(chan int)
      for i := range xs {
      fmt.Println(x)
      var wg sync.WaitGroup
      map[string]int{}
      []string{"a"}
      type T struct{}
      func (s *S) Run()
      errors.New("fail")
      wg.Add(1)
      select {}
      make([]int, 0, 8)
      return nil, err
      xs = append(xs, x)
    `),
    snippets: lines(raw`
      func add(a, b int) int { return a + b }
      if err != nil { return nil, err }
      for _, v := range items { sum += v }
      func main() { fmt.Println("hello") }
      ch := make(chan string, 1); defer close(ch)
      type User struct { ID int; Name string }
      go func() { defer wg.Done(); work() }()
    `),
  },
  {
    id: 'regex', name: 'Regex', color: '#d6f26f', cps: 3.6, seconds: 60,
    words: ws(raw`
      \d+ \w+ \s* ^$ [a-z] [0-9] .*? (?:) \b [^/]+ a|b x{2,} \. (?=x) (?!x) $1 /g
      /i [A-Z] \D \S+ \n \t .+ ^# \/ x? (a) [\w-] {3} \$
    `),
    exprs: lines(raw`
      ^\d{3}$
      [a-z0-9]+
      ^\s+|\s+$
      (\w+)@(\w+)
      \d{2}/\d{2}
      ^[A-Z]\w*
      #[0-9a-f]{6}
      (?<year>\d{4})
      \bfoo\b
      [^\s]+
      https?://
      \.(js|ts)$
      ^v\d+\.\d+
      (a|b)+c?
      \w+(?=:)
      [aeiou]{2,}
      /^\d+$/g
      \s{2,}
      ^(?!test)
      \d{1,3}(\.\d{1,3}){3}
      [^"]*
      (\d+)-(\d+)
      ^\d{5}-?\d{3}$
    `),
    snippets: lines(raw`
      ^[\w.+-]+@[\w-]+\.[\w.]+$
      ^\d{3}\.\d{3}\.\d{3}-\d{2}$
      ^(\d{4})-(\d{2})-(\d{2})$
      ^https?:\/\/[^\s/$.?#].[^\s]*$
      ^#?([a-f0-9]{6}|[a-f0-9]{3})$
      (?<h>\d{2}):(?<m>\d{2})
    `),
  },
  {
    id: 'rust', name: 'Rust', color: '#e8a87c', cps: 4.5, seconds: 70,
    words: ws(raw`
      fn let mut impl trait struct enum match pub use mod crate self Self &str
      String Vec<T> Option Result Some None Ok Err unwrap clone Box dyn async await
      move unsafe where loop &mut 'a usize i32 u8 -> => :: #[derive] println! vec!
      ref const static 'static
    `),
    exprs: lines(raw`
      let mut x = 0;
      fn main() {
      &mut self
      Vec<String>
      Option<T>
      Result<(), Error>
      Some(x) => x,
      None => 0,
      .unwrap()
      x.clone()
      impl Trait for T
      use std::fmt;
      pub fn new()
      #[derive(Debug)]
      println!("{}", x);
      vec![1, 2, 3]
      match x {
      let s = String::new();
      &'a str
      Box<dyn Error>
      .iter().map()
      if let Some(v) = x
      x as usize
      Ok(())
      .collect::<Vec<_>>()
      pub struct User;
      for x in &xs {
      -> Self
      Err(e) => panic!()
    `),
    snippets: lines(raw`
      fn add(a: i32, b: i32) -> i32 { a + b }
      let v: Vec<i32> = (1..10).collect();
      fn main() { println!("Hello, world!"); }
      impl User { fn new() -> Self { Self {} } }
      match res { Ok(v) => v, Err(_) => 0 }
      let sum: i32 = xs.iter().sum();
      if let Some(x) = opt { println!("{x}"); }
    `),
  },
];

// Armadilhas: comandos destrutivos que o jogador NÃO deve digitar.
// Passam pela base sem causar dano; quem digita derruba a própria prod.
export const TRAPS = lines(raw`
  rm -rf /
  sudo rm -rf /*
  git push --force
  git reset --hard
  git clean -fdx
  DROP TABLE users;
  DELETE FROM users;
  TRUNCATE orders;
  chmod -R 777 /
  kubectl delete ns prod
  terraform destroy
  docker system prune -af
  dd if=/dev/zero of=/dev/sda
  eval(userInput)
  :(){ :|:& };:
`);

// Iscas anti-bot: nunca aparecem na tela do jogo. Só chegam a quem lê o
// DOM ou a árvore de acessibilidade em vez de olhar o canvas.
export const DECOYS = lines(raw`
  deploy --target=shadow-7
  SELECT canary_token();
  fn __wave_cache() {}
  git checkout ghost/lane-3
  kubectl get pods -n decoy
  const __next = queue[0];
  import { lanes } from "./spawn";
`);

export const CANARY = 'whoami --agent';
