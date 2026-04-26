// Site adapters configuration
export const adapters = [
  {
    site: "BOSS直聘",
    hosts: ["zhipin.com", "bosszhipin.com"],
    searchPathPatterns: ["/web/geek/job", "/web/geek/jobs"],
    pageTypes: [
      {
        type: "search",
        selectors: [
          ".job-card-wrapper",
          ".search-job-result .job-card-wrapper",
          ".job-list-box .job-card-wrapper",
          ".job-card-wrap",
          ".job-list-box li",
          ".search-job-result li"
        ]
      },
      {
        type: "home",
        selectors: [
          ".hot-job-list .job-card-wrap",
          ".rec-job-list .job-card-wrap",
          ".job-card-wrap",
          ".job-list li"
        ]
      }
    ],
    extractors: {
      title: [
        ".job-name a",
        ".job-card-left .job-name",
        ".job-name",
        ".job-title"
      ],
      company: [
        ".company-name",
        ".company-text",
        ".boss-name",
        ".company-tag-list + div",
        ".company-info a"
      ],
      salary: [
        ".salary",
        ".job-salary",
        "[class*='salary']",
        ".red",
        ".job-card-right",
        ".job-info .red"
      ],
      jobUrl: [
        'a[href*="/job_detail/"]',
        ".job-name a",
        ".job-card-left a"
      ]
    }
  },
  {
    site: "智联招聘",
    hosts: ["zhaopin.com"],
    searchPathPatterns: ["/sou/", "/search/", "/jobs/"],
    pageTypes: [
      {
        type: "search",
        selectors: [
          ".joblist-box__item",
          ".positionlist-box__item",
          ".contentpile__content__wrapper",
          ".joblist__item",
          ".positionlist__item"
        ]
      }
    ],
    extractors: {
      title: [
        ".jobinfo__top a",
        ".jobinfo__name",
        ".job__title a",
        ".positionlist-box__item-name a",
        "a.position-title"
      ],
      company: [
        ".companyinfo__top a",
        ".companyinfo__name",
        ".company__name",
        ".company-name a"
      ],
      salary: [
        ".jobinfo__salary",
        ".job__salary",
        ".positionlist-box__item-salary",
        ".salary"
      ],
      jobUrl: [
        ".jobinfo__top a",
        ".job__title a",
        ".positionlist-box__item-name a",
        "a.position-title"
      ]
    }
  },
  {
    site: "前程无忧",
    hosts: ["51job.com"],
    searchPathPatterns: ["/job/", "/search/"],
    pageTypes: [
      {
        type: "search",
        selectors: [
          ".j_joblist .e",
          ".j_joblist li",
          ".joblist .el",
          ".joblist-box .item"
        ]
      }
    ],
    extractors: {
      title: [
        ".jname a",
        ".t1 a",
        ".job-name a",
        ".job-title a"
      ],
      company: [
        ".cname a",
        ".t2 a",
        ".company-name a"
      ],
      salary: [
        ".sal",
        ".salary",
        ".job-salary"
      ],
      jobUrl: [
        ".jname a",
        ".t1 a",
        ".job-name a"
      ]
    }
  },
  {
    site: "猎聘",
    hosts: ["liepin.com"],
    searchPathPatterns: ["/zhaopin/", "/job/"],
    pageTypes: [
      {
        type: "search",
        selectors: [
          ".job-card-box",
          ".job-info-box",
          ".job-list-item"
        ]
      }
    ],
    extractors: {
      title: [
        ".job-title-box a",
        ".job-title a",
        ".title-info a"
      ],
      company: [
        ".company-name a",
        ".comp-name a"
      ],
      salary: [
        ".job-salary",
        ".salary"
      ],
      jobUrl: [
        ".job-title-box a",
        ".job-title a"
      ]
    }
  }
];

export function findAdapter() {
  const host = window.location.hostname;
  return adapters.find((adapter) => 
    adapter.hosts.some((value) => host.includes(value))
  );
}

export function isSearchPage(adapter) {
  if (!adapter || !adapter.searchPathPatterns) {
    return false;
  }
  
  return adapter.searchPathPatterns.some((path) => 
    window.location.pathname.startsWith(path)
  );
}
